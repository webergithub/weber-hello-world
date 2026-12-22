/* 示例相册：图片都是自己的毛绒角色截图，不是真人照片。试玩页和自动测试共用。 base 是图片所在的文件夹 */
module.exports = (base, fly) => {
  const p = (age, zh, en, o) => Object.assign({ age, zh, en, src: `${base}${age}.jpg` }, o);
  const strokes = [[120, 250, 160, 150, 230, 130, 260, 210, 190, 330, 120, 250], [330, 150, 330, 340], [330, 240, 430, 240], [430, 150, 430, 340], [540, 240, 600, 160, 660, 200, 610, 330, 540, 240], [740, 150, 790, 330, 850, 150], [120, 420, 300, 440, 520, 410, 760, 440, 880, 420]];
  return { name: { zh: '糖糖', en: 'Tina' }, music: { album: 'builtin:lullaby', cake: 'builtin:birthday', volume: 0.45 }, photos: [
    p(0, '出生啦', 'Hello, world', { note: { text: '欢迎你来到我们家' } }), p(1, '第一步', 'First steps', { more: [`${base}1-b.jpg`, `${base}0.jpg`, `${base}2.jpg`], moreNotes: [{ text: '扑进妈妈怀里' }], note: { text: '摇摇晃晃，走过来了', strokes } }),
    p(2, '爱上绘本', 'Story time'), p(3, '上幼儿园', 'Preschool days', { more: [`${base}3-b.jpg`, `${base}4.jpg`] }), p(4, '小小画家', 'Little artist'), p(5, '学骑车', 'Learning to ride'), p(6, '上小学', 'First day of school'),
    p(7, '换牙啦', 'Tooth fairy visit', { more: [`${base}7-b.jpg`, `${base}6.jpg`] }), p(8, '去旅行', 'Big adventure', { video: `${base}${fly || 'fly.mp4'}` }), p(9, '登上舞台', 'On stage'), p(10, '十岁啦', 'Double digits!')
  ] };
};
