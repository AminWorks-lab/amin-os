"""Reproducible extension archive and offline preview. Python 3, standard library only."""
import base64
import json
from pathlib import Path
import posixpath
import re
import zipfile

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / 'dist'
VERSION = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))['version']
BASENAME = f'AminOS-platform-{VERSION}'


def files():
    folders = ('apps', 'core', 'host', 'services', 'ui')
    candidates = [ROOT / f for f in ('index.js', 'host.css', 'system.js', 'catalog.js', 'manifest.json')]
    candidates.extend(p for name in folders for p in (ROOT / name).rglob('*'))
    for file in sorted(candidates):
        rel = file.relative_to(ROOT)
        if not file.is_file() or any(part in ('dist', 'tests') for part in rel.parts):
            continue
        brand_assets = ('ui/fonts/Courgette-Regular.ttf', 'ui/fonts/Courgette-OFL.txt')
        if file.name.startswith('preview.') or (file.name != 'manifest.json' and file.suffix not in {'.css', '.js'}
                                                and rel.as_posix() not in brand_assets):
            continue
        if not file.resolve().is_relative_to(ROOT):
            raise ValueError(rel)
        yield rel.as_posix(), file.read_bytes()


def archive(entries):
    target = DIST / (BASENAME + '.zip')
    with zipfile.ZipFile(target, mode='w') as output:
        for name, data in entries.items():
            info = zipfile.ZipInfo(name)
            info.compress_type = zipfile.ZIP_DEFLATED
            output.writestr(info, data)
    with zipfile.ZipFile(target) as package:
        assert not package.testzip() and set(package.namelist()) == set(entries)
        assert all(package.read(name) == content for name, content in entries.items())
    print(target, len(entries), 'files')


def data_url(mime, data):
    return 'data:' + mime + ';base64,' + base64.b64encode(data).decode('ascii')


def preview(entries):
    # Import maps preserve native module boundaries and lazy activation under file://.
    scripts = {k: v for k, v in entries.items() if k.endswith('.js')}
    scripts['preview.js'] = (ROOT / 'preview.js').read_bytes()
    urls = {}
    for name, raw in scripts.items():
        def rewrite(match):
            target = posixpath.normpath(posixpath.join(posixpath.dirname(name), match[2]))
            if target not in scripts:
                raise ValueError(f'{name} imports unknown module {target}')
            return match[1] + 'amin-preview/' + target + match[3]

        source = re.sub(r"""((?:\bfrom\s+|\bimport\s*\(\s*)['"])(\.[^'"]+)(['"])""", rewrite, raw.decode('utf-8'))
        if name == 'ui/shell.js':
            for sheet in ['ui.css', 'start.css']:
                source = source.replace(f"new URL('./{sheet}', import.meta.url).href",
                                        json.dumps(data_url('text/css', entries['ui/' + sheet])))
        urls['amin-preview/' + name] = data_url('text/javascript', source.encode('utf-8'))
    page = (ROOT / 'preview.html').read_text(encoding='utf-8')
    for name in ('host.css', 'preview.css'):
        css = (ROOT / name).read_text(encoding='utf-8')
        if name == 'host.css':
            font = 'ui/fonts/Courgette-Regular.ttf'
            css = css.replace('./' + font, data_url('font/ttf', entries[font]))
            css += '\n/* ' + entries['ui/fonts/Courgette-OFL.txt'].decode('utf-8') + ' */\n'
        page = page.replace(f'<link rel="stylesheet" href="{name}">', '<style>' + css + '</style>')
    page = page.replace('<script type="module" src="preview.js"></script>',
                        '<script type="importmap">' + json.dumps({'imports': urls}) +
                        '</script><script type="module">import "amin-preview/preview.js";</script>')
    page = page.replace('<head>', """<head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; font-src data:; img-src data: blob:; media-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'">""")
    target = DIST / (BASENAME + '-preview.html')
    target.write_text(page, encoding='utf-8')
    print(target, target.stat().st_size, 'bytes')


if __name__ == '__main__':
    DIST.mkdir(exist_ok=True)
    entries = dict(files())
    archive(entries)
    preview(entries)
