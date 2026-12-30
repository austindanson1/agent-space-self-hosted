import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
export async function notices(result, file, extra = []) {
  const dependencies = new Set(extra);
  for (const output of Object.values(result.metafile.outputs))
    for (const [relative, info] of Object.entries(output.inputs)) {
      if (!info.bytesInOutput || !relative.includes('node_modules/')) continue;
      const match = relative.match(/^(.+\/)?node_modules\/(?:@[^/]+\/)?[^/]+/);
      if (match) dependencies.add(match[0]);
    }
  const parts = ['Third-party software licenses'];
  for (const dir of [...dependencies].sort()) {
    const { name, version } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    const files = (await readdir(dir)).filter((n) => /^(?:LICEN[CS]E|COPYING|NOTICE)(?:\..*)?$/i.test(n));
    if (!files.length) throw Error('Missing third-party notice for ' + name);
    parts.push(name + ' ' + version);
    for (const license of files) parts.push((await readFile(join(dir, license), 'utf8')).trim());
  }
  await writeFile(file, parts.join('\n\n') + '\n');
}
