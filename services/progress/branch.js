import { checkLive, ensure, failure, unfinished } from '../../core/guard.js';
import { branchHost, waitForBranch, withBranchReceipt } from '../../host/branch.js';
import { hydrate, selection } from '../../host/selection.js';
import { branchFile, branchRoute, exportPoint, exportVersion } from './history.js';
import { findPin } from './model.js';
import { sha256HexSync as hash } from './digest.js';

const changed = '检查点前文不匹配。请回到原聊天，核对楼层、编辑和所选候选。';
const uncertain = '酒馆没有确认分支创建结果。为避免重复，请在聊天列表核对，必要时手动导出分支副本。';
const retry = '已建分支，未收纳资料。可从原检查点重试收纳，或手动导出分支副本。';

function checkpoint(graph, pin) {
    const row = pin.id ? findPin(graph, pin.id) : graph.changes[pin.version];
    ensure(row && row.action !== 'erased' && row.node > 0, 'BRANCH_POINT',
        '只有带原聊天楼层的检查点才能新开分支。');
    const path = [];
    for (let i = row.node; i > 0; i = graph.nodes[i].parent) path.push(graph.nodes[i].hash);
    return { path: path.reverse(), id: row.id, title: pin.id ? row.title : '检查点 ' + (pin.version + 1) };
}

// The graph records all non-system messages. Count actual host slots for
// bookmarks.js and additionally check intervening system rows during transfer.
function prefix(chat, path) {
    let count = 0;
    const system = [];
    for (let index = 0; index < chat.length; index++) {
        const row = chat[index];
        ensure(row, 'BRANCH_PATH', changed);
        if (row.is_system) system.push([index, row.mes]);
        else if (++count === path.length) return { index, system: hash(JSON.stringify(system)) };
    }
    throw failure('BRANCH_PATH', changed);
}

function verify(scope, path, expected, exact) {
    const chat = scope.context().chat;
    const { index, system } = prefix(chat, path);
    ensure(expected.index === index && expected.system === system && (!exact || chat.length === index + 1),
        'BRANCH_PATH', changed);
    const ticket = selection(scope, { index, assertActive: scope.assertActive });
    ensure(ticket.tokens.length === path.length && ticket.tokens.every((token, i) => token === path[i]),
        'BRANCH_PATH', changed);
    return ticket;
}

async function collect(receiver, point, source, path, expected, savedKey, write) {
    const { scope, signal, report, restore } = receiver;
    try {
        branchRoute(source, scope.key);
        const identity = hash(scope.key);
        ensure(!savedKey || savedKey === identity, 'BRANCH_SCOPE', '同名聊天的身份发生变化，未收纳资料。');
        const origin = JSON.parse(source)[3];
        function active() {
            checkLive(signal);
            scope.assertActive();
            ensure(String(scope.context().chatMetadata?.main_chat ?? '') === origin,
                'BRANCH_SCOPE', '无法确认新分支的来源聊天。');
        }
        active();
        // Keep a verified destination identity even if first-time candidate
        // hydration or prefix verification fails before the restore dialog.
        write(identity);
        await hydrate(scope, expected.index, signal);
        active();
        const ticket = verify(scope, path, expected, true);
        const check = () => {
            active();
            ticket.assertActive();
            const chat = scope.context().chat;
            ensure(chat.length === expected.index + 1 && prefix(chat, path).system === expected.system,
                'BRANCH_PATH', changed);
        };
        const message = await restore(point, check);
        check();
        if (message) write('done');
        report({ text: message || retry });
        return message || retry;
    } catch (error) {
        if (!signal.aborted) report({ text: error.message + ' ' + retry, error: true });
        throw error;
    }
}

export async function startBranch({ scope, graph, models, pin, check, verify: readBack, confirm, signal, drafts,
    host = branchHost, receipt = withBranchReceipt, receive = waitForBranch }) {
    function guard() {
        checkLive(signal);
        check();
        ensure(![...(drafts?.values() ?? [])].some(app => unfinished(app.memory)),
            'DIRTY', '请先处理未保存的应用草稿和楼层暂存，再新开分支。');
    }
    guard();
    const source = scope.key;
    const { id, path, title } = checkpoint(graph, pin);
    const expected = prefix(scope.context().chat, path);
    const ticket = verify(scope, path, expected, false);
    const data = branchFile(pin.id ? exportPoint(graph, pin.id, source, models)
        : exportVersion(graph, pin.version, source, models));
    const file = new Blob([JSON.stringify(data)], { type: 'application/json' });
    ensure(file.size <= 32 * 1024 * 1024, 'FILE_SIZE', '分支副本超过 32 MiB，无法安全收纳。');
    const operation = hash(JSON.stringify([source, id, ticket.key]));
    return receipt(operation, async (previous, write) => {
        guard();
        ensure(previous !== 'done', 'BRANCH_DONE', '这个检查点已创建分支并收纳。请从酒馆聊天列表打开。');
        ensure(previous === null || /^[a-f0-9]{64}(?::[a-f0-9]{64})?$/.test(previous),
            'BRANCH_UNCERTAIN', uncertain);
        const create = previous ? null : await host();
        guard();
        ticket.assertActive();
        const accepted = await confirm({
            title: previous ? '重新收纳到已建分支？' : '从“' + title + '”新开聊天分支？',
            description: scope.label + ' · ' + ticket.label + '。' + (previous ?
                '确认后请在 90 秒内手动切换到先前建立的分支。不会再建聊天。' :
                '酒馆会复制到这一楼并切换聊天，在原楼记录分支链接。保留原聊天正文和已有进度。') +
                '前文核对通过后另行确认收纳这份存档。不会自动读档或转移应用安装、设置和授权。',
            accept: previous ? '等待切换' : '新建并切换', signal,
        });
        if (accepted !== true) return '';
        guard();
        await readBack?.();
        guard();
        ticket.assertActive();
        verify(scope, path, expected, false);
        let [target, savedKey] = previous?.split(':') ?? [];
        if (create) {
            write('pending');
            let name;
            try { name = await create(expected.index); }
            catch { throw failure('BRANCH_UNCERTAIN', uncertain); }
            if (name === null) {
                write(null);
                throw failure('BRANCH_CANCELLED', '酒馆未创建分支，请检查聊天后重试。');
            }
            ensure(typeof name === 'string' && name.trim() && name !== JSON.parse(source)[3],
                'BRANCH_UNCERTAIN', uncertain);
            target = hash(name);
            write(target);
        }
        // The old scope is no longer valid here. Use only the new session's
        // own restore API, with its normal confirmation and read-back checks.
        const receiver = await receive(key => {
            try {
                branchRoute(source, key);
                return hash(JSON.parse(key)[3]) === target;
            } catch { return false; }
        }, previous ? 90000 : 10000);
        return collect(receiver, file, source, path, expected, savedKey,
            value => write(value === 'done' ? value : target + ':' + value));
    });
}
