"""Microsoft Rocketbox (MIT) FBX → 游戏用 GLB。
blender -b -P people.blender.py -- <rocketbox/Assets> <输出目录> <Avatar 名...>；名字写 anims:m / anims:f 则烘焙动捕片段。"""
import bpy, sys, os, glob
from mathutils import Matrix, Quaternion
root, out, *names = sys.argv[sys.argv.index('--') + 1:]
FACE = ('Eye', 'Jaw', 'Lip', 'Tongue', 'Mouth', 'Masseter', 'Caninus', 'Cheek', 'brow', 'Nose')

def imp(f):
    old = set(bpy.data.objects); acts = set(bpy.data.actions)
    bpy.ops.wm.fbx_import(filepath=f)
    return [o for o in bpy.data.objects if o not in old], [a for a in bpy.data.actions if a not in acts]

def avatar(name):
    bpy.ops.wm.read_factory_settings(use_empty=True); d = f'{root}/Avatars/Adults/{name}'
    new, acts = imp(f'{d}/Export/{name}.fbx')
    arm = next(o for o in new if o.type == 'ARMATURE'); me = next(o for o in new if o.type == 'MESH')
    arm.animation_data_clear()
    for p in arm.pose.bones: p.matrix_basis = Matrix()
    for o in new:
        if o.type == 'EMPTY': bpy.data.objects.remove(o)
    # 表情骨骼并入头部，减少骨骼数
    vg = me.vertex_groups; head = vg.get('Bip01 Head') or vg.new(name='Bip01 Head'); face = {g.index for g in vg if any(k in g.name for k in FACE)}
    for v in me.data.vertices:
        w = sum(g.weight for g in v.groups if g.group in face)
        if w > 0: head.add([v.index], w, 'ADD')
    for i in sorted(face, reverse=True): vg.remove(vg[i])
    bpy.context.view_layer.objects.active = arm; bpy.ops.object.select_all(action='DESELECT'); arm.select_set(True); me.select_set(True)
    if me.parent: 
        mw = me.matrix_world.copy(); me.parent = None; me.matrix_world = mw
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    me.parent = arm; bpy.ops.object.mode_set(mode='EDIT')
    for b in list(arm.data.edit_bones):
        if any(k in b.name for k in FACE): arm.data.edit_bones.remove(b)
    bpy.ops.object.mode_set(mode='OBJECT')
    T = {os.path.basename(f).lower().replace('.tga', ''): f for f in glob.glob(f'{d}/Textures/*.tga')}
    for m in me.data.materials:
        part = m.name.split('.')[0].lower().split('_')[-1]
        m.use_nodes = True; N = m.node_tree; N.nodes.clear(); B = N.nodes.new('ShaderNodeBsdfPrincipled'); O = N.nodes.new('ShaderNodeOutputMaterial'); N.links.new(B.outputs[0], O.inputs[0]); m.name = part; B.inputs['Roughness'].default_value = .8
        def tex(kind, cs):
            f = next((T[k] for k in T if part in k and k.endswith(kind) and 'wr' not in k), None)
            if not f: return None
            n = N.nodes.new('ShaderNodeTexImage'); n.image = bpy.data.images.load(f); n.image.colorspace_settings.name = cs; return n
        c = tex('color', 'sRGB'); n = tex('normal', 'Non-Color')
        if c: N.links.new(c.outputs[0], B.inputs['Base Color'])
        if c and part == 'opacity': N.links.new(c.outputs[1], B.inputs['Alpha'])
        if n: q = N.nodes.new('ShaderNodeNormalMap'); N.links.new(n.outputs[0], q.inputs[1]); N.links.new(q.outputs[0], B.inputs['Normal'])
    return arm, me

def order(arm):
    o = []
    def f(b): o.append(b.name); [f(c) for c in b.children]
    [f(b) for b in arm.data.bones if not b.parent]; return o

def anims(sex):
    arm, me = avatar('Male_Adult_01' if sex == 'm' else 'Female_Adult_01'); sc = bpy.context.scene; keep = []
    M = f'{root}/Animations/all_animations_max_motextr_'
    for clip, f in (('idle', f'static/{sex}_idle_neutral_01'), ('walk', f'xy/{sex}_walk_neutral'), ('run', f'xy/{sex}_run_neutral'), ('sit', f'static/{sex}_sit_chair_idle_neutral_01'), ('crouch', f'static/{sex}_crouch_idle')):
        new, acts = imp(f'{M}{f}.max.fbx'); src = next(o for o in new if o.type == 'ARMATURE'); r = src.animation_data.action.frame_range
        a, b = int(r[0]), int(r[1]); still = clip not in ('walk', 'run'); b = min(b, a + (180 if clip == 'idle' else 60)); step = 3 if still else 1
        hs = (src.matrix_world @ src.data.bones['Bip01 Pelvis'].matrix_local).translation.z; ht = arm.data.bones['Bip01 Pelvis'].matrix_local.translation.z
        act = bpy.data.actions.new(clip); arm.animation_data_create(); arm.animation_data.action = act; p0 = None
        for fr in range(a, b + 1, step):
            sc.frame_set(fr); W = src.matrix_world; done = {}
            for n in order(arm):
                pb = arm.pose.bones[n]; bone = pb.bone; sp = src.pose.bones.get(n)
                rest = bone.matrix_local; parent = done[bone.parent.name] @ (bone.parent.matrix_local.inverted() @ rest) if bone.parent else rest
                if sp:
                    q = (W @ sp.matrix).to_quaternion()   # 同为 Biped 骨架，骨骼局部轴一致，直接用世界朝向
                else: q = parent.to_quaternion()
                loc = parent.translation.copy()
                if n == 'Bip01 Pelvis':
                    p = (W @ sp.matrix).translation
                    if p0 is None: p0 = p.copy()
                    loc = rest.translation.copy(); loc.z = p.z * ht / hs; loc.x += (p.x - p0.x) * (1 if clip == 'idle' else 0); loc.y += p.y - p0.y if clip == 'idle' else 0
                m = Matrix.LocRotScale(loc, q, (1, 1, 1)); done[n] = m
                pb.rotation_mode = 'QUATERNION'; pb.matrix_basis = parent.inverted() @ m
                t = 1 + (fr - a); pb.keyframe_insert('rotation_quaternion', frame=t)
                if n == 'Bip01 Pelvis': pb.keyframe_insert('location', frame=t)
        w = src.data.bones; print('##', sex, clip, a, b, 'pelvis', round(hs, 3), round(ht, 3)); keep.append(act)
        for o in new: bpy.data.objects.remove(o)
    arm.animation_data.action = None
    for act in keep:
        tr = arm.animation_data.nla_tracks.new(); tr.name = act.name; tr.strips.new(act.name, 1, act)
    for x in list(bpy.data.actions):
        if x not in keep: bpy.data.actions.remove(x)
    return arm

for n in names:
    an = n.startswith('anims:'); arm = anims(n[-1]) if an else avatar(n)[0]
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.export_scene.gltf(filepath=f'{out}/{n.replace("anims:", "anims_")}.glb', export_format='GLB', export_animations=an, export_animation_mode='NLA_TRACKS', export_force_sampling=True, export_frame_step=1, export_yup=True, export_image_format='AUTO', export_tangents=False, export_def_bones=False, export_optimize_animation_size=True)
    print('## out', n, os.path.getsize(f'{out}/{n.replace("anims:", "anims_")}.glb') >> 10, 'KB')
