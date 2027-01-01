import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createDirectory } from '../core/directory.js';
import { emptyRecord } from '../core/storage.js';
import { openSession } from '../core/session.js';
import { catalog } from '../catalog.js';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');

test('扩展、安装包和各内置应用使用同一版本，示例页面从实际运行的扩展读取版本', () => {
    const { version } = JSON.parse(read('manifest.json'));
    assert.equal(JSON.parse(read('package.json')).version, version);
    assert.ok(catalog.length && catalog.every(item => item.manifest.version === version));
    assert.ok(read('preview.js').includes('globalThis.AminOSPlatform.version'));
    assert.ok(read('README.md').includes('AminOS-platform-' + version + '-preview.html'));
});

// The empty system must have no dependency on running either current app.
test('完全空目录也能打开，既不登记身份也不产生业务数据', async () => {
    const abort = new AbortController();
    let loaded = 0;
    const unused = () => assert.fail('空目录无须调用应用、设置、授权和写入');
    const session = await openSession({
        scope: { key: 'A', label: '聊天甲', assertActive() {}, ensureProfile: unused },
        directory: createDirectory([], {}), contracts: {}, signal: abort.signal, drafts: new Map(),
        storage: { load(key) { loaded++; return emptyRecord(key); }, commit: unused },
        confirm: unused, bindServices: unused, report: unused, changed: unused, committed: unused,
    });
    assert.equal(loaded, 1);
    assert.deepEqual(session.snapshot(), { key: 'A', label: '聊天甲', revision: 0, apps: [], calls: [] });
    assert.deepEqual(session.exportData().data, {});
    await assert.rejects(session.mount('missing.app', {}), { code: 'UNAVAILABLE' });
    abort.abort();
    assert.throws(session.snapshot, { code: 'EXPIRED' });
});

test('启动静态依赖止于目录和通用宿主服务，应用代码与语音引擎按需载入', () => {
    const files = new Set();
    function walk(file) {
        assert.ok(file.href.startsWith(root.href), file.href);
        const path = file.href.slice(root.href.length);
        if (files.has(path)) return;
        files.add(path);
        const source = read(path);
        for (const [, relative] of source.matchAll(/\b(?:from|import)\s*['"]([^'"]+)['"]/g)) {
            walk(new URL(relative, file));
        }
    }
    const manifest = JSON.parse(read('manifest.json'));
    walk(new URL(manifest.js, root));
    assert.ok(files.has('catalog.js') && files.has('core/session.js') && files.has('ui/shell.js'));
    assert.deepEqual([...files].filter(path => /^(apps|services|tests)\/|^preview/.test(path)), []);
    assert.ok(read(manifest.js).includes("version: '" + manifest.version + "'"));
    assert.ok(read(manifest.css).includes('.amin-platform-actions'));
});

test('应用无法通过静态导入穿透到其他应用或旧插件，内核和桌面没有写死业务包名', () => {
    // Walk only runtime sources. An isolated host can create/delete staging
    // files under dist while this check runs, and large archives are private.
    const paths = ['apps', 'core', 'host', 'ui'].flatMap(dir =>
        readdirSync(new URL(dir + '/', root), { recursive: true }).map(name => dir + '/' + name.replaceAll('\\', '/')));
    for (const path of paths.filter(path => path.endsWith('.js'))) {
        if (/^(core|ui|host)\//.test(path)) {
            assert.doesNotMatch(read(path), /\bamin\.(?:writing|reading)\b/, path);
        }
        if (!path.startsWith('apps/')) continue;
        const source = read(path), file = new URL(path, root);
        const base = new URL(path.split('/').slice(0, 2).join('/') + '/', root);
        for (const [, specifier] of source.matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
            assert.ok(new URL(specifier, file).href.startsWith(base.href), path + ' ' + specifier);
        }
        assert.doesNotMatch(source, /\b(?:SillyTavern|__TAURITAVERN__|extensionSettings|indexedDB|localStorage|fetch)\b/, path);
    }
});
