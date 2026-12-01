import hashlib
import json
import os
import stat
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

vsix, target = sys.argv[1:]
manifest = json.loads(Path('package.json').read_text(encoding='utf-8'))
binary = 'tift.exe' if target == 'win32-x64' else 'tift'
with zipfile.ZipFile(vsix) as archive:
    identity = ET.fromstring(archive.read('extension.vsixmanifest')).find('.//{*}Identity')
    for key, value in {'Id': manifest['name'], 'Publisher': manifest['publisher'], 'Version': manifest['version'], 'TargetPlatform': target}.items():
        if identity is None or identity.get(key) != value:
            raise ValueError(f'Invalid VSIX identity: {key}')
    files = [name for name in archive.namelist() if name.startswith('extension/resources/bin/')]
    if files != [f'extension/resources/bin/{binary}']:
        raise ValueError('Unexpected bundled runtimes')
    info = archive.getinfo(files[0])
    content = archive.read(info)
    reference = Path('resources/bin', binary).read_bytes()
    if hashlib.sha256(content).digest() != hashlib.sha256(reference).digest():
        raise ValueError('Packaged binary differs from verified release asset')
    mode = info.external_attr >> 16
    if os.name != 'nt' and not mode & stat.S_IXUSR:
        raise ValueError('Packaged binary has no executable permission')
    icon_name = manifest['icon']
    icon = archive.read('extension/' + icon_name)
    if not icon.startswith(b'\x89PNG\r\n\x1a\n'):
        raise ValueError('Packaged extension icon is not a PNG image')
    packaged_manifest = json.loads(archive.read('extension/package.json'))
    for key in ('name', 'publisher', 'version', 'main', 'tiftRuntimeVersion'):
        if packaged_manifest[key] != manifest[key]:
            raise ValueError(f'Packaged extension manifest mismatch: {key}')
    with tempfile.TemporaryDirectory() as temporary:
        entry = Path(temporary, 'extension.cjs')
        entry.write_bytes(archive.read('extension/' + Path(packaged_manifest['main']).as_posix()))
        subprocess.run(['node', '-e', '''
            const Module = require('node:module');
            const load = Module._load;
            Module._load = function (id, ...args) {
                if (id === 'vscode') return {};
                if (id !== process.argv[1] && !Module.isBuiltin(id)) throw Error(`Unbundled import: ${id}`);
                return load.call(this, id, ...args);
            };
            if (typeof require(process.argv[1]).activate !== 'function') throw Error('Missing activation function');
        ''', str(entry)], cwd=temporary, check=True)
        unpacked = Path(temporary, binary)
        unpacked.write_bytes(content)
        unpacked.chmod(0o755)
        version = subprocess.check_output([str(unpacked), '--version'], text=True).strip()
        if version != 'tift ' + manifest['tiftRuntimeVersion']:
            raise ValueError('Packaged binary reported the wrong version')
    print(f"{vsix}: verified extension {manifest['version']}, {target}, {version}, {hashlib.sha256(content).hexdigest()}")
