// Set the Windows exe icon and version info without Wine (pure-JS PE resource editing).
import fs from 'node:fs';
import path from 'node:path';
import * as ResEdit from 'resedit';

export default async function afterPack(ctx) {
  // the help page reads these at run time — fail the build instead of shipping a broken help page
  // ASCII names only inside the package (the portable zip is opened by Windows Explorer)
  const docs = path.join(ctx.appOutDir, 'resources', 'app', 'docs');
  const cn = path.join(docs, '业界动态监测-需求文档.docx');
  if (fs.existsSync(cn)) fs.renameSync(cn, path.join(docs, 'requirements.docx'));
  for (const f of ['docs/requirements.md', 'docs/guide.md', 'docs/requirements.docx', 'web/dist/index.html']) {
    const p = path.join(ctx.appOutDir, 'resources', 'app', f);
    if (ctx.electronPlatformName === 'win32' && !fs.existsSync(p)) throw new Error(`packaged app is missing ${f}`);
  }
  if (ctx.electronPlatformName !== 'win32') return;
  const info = ctx.packager.appInfo;
  const exePath = path.join(ctx.appOutDir, `${info.productFilename}.exe`);
  const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);
  const ico = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(ctx.packager.projectDir, 'build', 'icon.ico')));
  const groups = res.entries.filter((e) => e.type === 14);
  const target = groups[0] || { id: 1, lang: 1033 };
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, target.id, target.lang, ico.icons.map((i) => i.data));
  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0] || ResEdit.Resource.VersionInfo.createEmpty();
  const [a, b, c] = info.version.split('.').map(Number);
  vi.setFileVersion(a, b, c, 0, 1033); vi.setProductVersion(a, b, c, 0, 1033);
  for (const lang of vi.getAllLanguagesForStringValues()) {
    vi.setStringValues(lang, { ProductName: info.productName, FileDescription: info.productName, CompanyName: info.companyName || 'News Monitor',
      LegalCopyright: info.copyright || '', OriginalFilename: `${info.productFilename}.exe`, InternalName: info.productFilename, FileVersion: info.version, ProductVersion: info.version });
  }
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log(`  • exe icon + version info set (${path.basename(exePath)})`);
}
