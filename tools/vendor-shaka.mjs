import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(), 'okima-shaka-'));
try {
  const version = '5.3.0';
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const output = execFileSync(npm, ['pack', `shaka-player@${version}`, '--prefer-offline','--ignore-scripts', '--json', '--pack-destination', dir], {encoding:'utf8', shell:process.platform === 'win32'});
  const file = JSON.parse(output)[0].filename;
  execFileSync('tar', ['-xzf', join(dir,file), '-C',dir]);
  mkdirSync('public/vendor',{recursive:true});
  copyFileSync(join(dir,'package/dist/shaka-player.experimental.js'),'public/vendor/shaka-player.experimental.js');
  for (const name of ['LICENSE','NOTICE']) if (existsSync(join(dir,'package',name))) copyFileSync(join(dir,'package',name),`public/vendor/shaka-${name}.txt`);
} finally { rmSync(dir,{recursive:true,force:true}); }
