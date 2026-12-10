// Sets the Windows .exe icon and version info without Wine (pure JS via resedit).
const fs = require('fs');
const path = require('path');

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== 'win32') return;
  const mod = await import('resedit');
  const R = mod.default && mod.default.NtExecutable ? mod.default : mod;
  const exe = path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.exe`);
  const ex = R.NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true });
  const res = R.NtExecutableResource.from(ex);
  const ico = R.Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'icon.ico')));
  const groups = R.Resource.IconGroupEntry.fromEntries(res.entries);
  const groupId = groups.length ? groups[0].id : 1;
  const lang = groups.length ? groups[0].lang : 1033;
  R.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, ico.icons.map(i => i.data));
  const v = ctx.packager.appInfo.version.split('.').map(Number);
  const vi = R.Resource.VersionInfo.fromEntries(res.entries)[0] || R.Resource.VersionInfo.createEmpty();
  vi.setFileVersion(v[0], v[1], v[2], 0);
  vi.setProductVersion(v[0], v[1], v[2], 0);
  const lg = vi.getAllLanguagesForStringValues()[0] || { lang: 1033, codepage: 1200 };
  vi.setStringValues(lg, {
    FileDescription: 'Codidor', ProductName: 'Codidor', CompanyName: 'Codidor', LegalCopyright: 'Copyright 2026 Ali Arshad Sadal',
    OriginalFilename: 'Codidor.exe', InternalName: 'Codidor', FileVersion: ctx.packager.appInfo.version, ProductVersion: ctx.packager.appInfo.version
  });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(ex);
  fs.writeFileSync(exe, Buffer.from(ex.generate()));
  console.log('  • set icon and version info on', path.basename(exe));
};
