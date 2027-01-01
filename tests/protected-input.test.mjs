import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInputAccess } from '../host/tavern.js';
import { protectInput } from '../host/protected-input.js';
import { fillInput } from '../apps/writing/draft.js';

const first = { id:'a', text:'【骰子 · 判定 · #a】\n1d6 [5] = 5' };
const second = { id:'b', text:'【骰子 · 判定 · #b】\n1. 1d6 [1] = 1\n2. 1d6 [6] = 6' };
function fixture(value, registry = [first, second]) {
    const f = {
        active:true, registry, events:[],
        node:{
            value, isConnected:true, ownerDocument:{defaultView:{Event}},
            dispatchEvent(event) { f.events.push(event.type); },
        },
    };
    const raw = createInputAccess({
        getNode:()=>f.node,
        assertActive() { if (!f.active) throw Error('已换聊天'); },
    });
    f.host = protectInput(raw, () => f.registry);
    return f;
}

test('输入只提取完整登记行，原顺序保留，连续改选与撤销没有额外骰点', () => {
    const initial = '开门\n' + second.text + '\n\n' + first.text;
    const f = fixture(initial);
    const {host} = f;
    assert.equal(host.input().body,'开门');
    let undo = fillInput(host, '甲', 'append', null, assert.fail);
    assert.equal(f.node.value, '开门\n甲\n' + second.text + '\n\n' + first.text);
    undo = fillInput(host, '乙', 'replace', undo, assert.fail);
    assert.equal(f.node.value,'乙\n' + second.text + '\n\n' + first.text);
    host.setInput(undo.original,undo.token);
    assert.equal(f.node.value,initial);
    assert.deepEqual(f.events,['input','input','input']);
});

test('结算说明及用户自由编辑的正文不被吞掉，撤销恢复原来的排版', () => {
    const original = '【已结算 · 开门】\n花费 1 点\n' + first.text + '\n以上为已确认的记录。\n后写的文字';
    const f = fixture(original);
    const before = f.host.input();
    assert.equal(before.body,'【已结算 · 开门】\n花费 1 点\n以上为已确认的记录。\n后写的文字');
    const next = f.host.setInput('修改后的内容',before.token);
    assert.equal(next.value,'修改后的内容\n' + first.text);
    f.host.setInput(before.body,next.token);
    assert.equal(f.node.value,original);
});

test('拒绝伪造、篡改或代为追加未附上的登记结果，不保护局部引用', () => {
    const quote = '他说：' + first.text;
    const f = fixture(quote);
    assert.equal(f.host.input().body,quote);
    for (const text of [first.text,second.text,first.text.replace('= 5','= 6'),'【骰子 · 测试 · #abc】\n99']) {
        assert.throws(() => f.host.setInput(text,f.host.input().token), {code:'INPUT_BLOCKS'});
        assert.equal(f.node.value,quote);
    }
    assert.equal(f.host.setInput('正文写了 1d6 [5] = 5',f.host.input().token).body,'正文写了 1d6 [5] = 5');
});

test('重复注册、空行、CRLF 与重复回显不造成重复追加', () => {
    const f = fixture(first.text.replaceAll('\n','\r\n'), [first,first,{id:'alias',text:first.text},null,{id:'blank',text:' '}]);
    const before = f.host.input();
    assert.equal(before.body,'');
    const next = f.host.setInput('写下行动\n' + first.text + '\n\n' + first.text,before.token);
    assert.equal(next.value,'写下行动\n' + first.text);
    assert.equal(next.body,'写下行动');
    assert.throws(() => f.host.setInput('又改',before.token),{code:'INPUT_CHANGED'});
    f.registry = [first, {...first,text:'冲突'}];
    assert.throws(() => f.host.input(),{code:'INPUT_BLOCKS'});
});

test('手改、换节点、登记失效、换聊天、跨实例令牌均阻止旧写入', () => {
    for (const alter of [
        f => { f.node.value += '手改'; },
        f => { f.node = {...f.node}; },
        f => { f.registry = []; },
        f => { f.active = false; },
    ]) {
        const f = fixture(first.text);
        const before = f.host.input();
        alter(f);
        const current = f.node.value;
        assert.throws(() => f.host.setInput('旧稿',before.token));
        assert.equal(f.node.value,current);
        assert.deepEqual(f.events,[]);
    }
    const a = fixture('甲'), b = fixture('甲');
    assert.throws(() => b.host.setInput('跨实例',a.host.input().token), {code:'INPUT_CHANGED'});
    assert.equal(b.node.value,'甲');
});

test('无登记时正文保持不变，新出现的登记不能静默接管旧稿', () => {
    const f = fixture('任意\n\n文字 \n', []);
    assert.equal(f.host.input().body,f.node.value);
    f.host.setInput('你好\n\n', f.host.input().token);
    assert.equal(f.node.value, '你好\n\n');
    const old = f.host.input();
    f.registry = [{ id:'pending', text:'你好' }];
    assert.throws(() => f.host.setInput('改变', old.token), {code:'INPUT_CHANGED'});
});

test('酒馆适配仅为要求保护的写作入口提供可编辑正文', async t => {
    const { bindServices } = await import('../host/tavern.js');
    const before = Object.getOwnPropertyDescriptor(globalThis,'document');
    const f = fixture('正文\n' + first.text);
    Object.defineProperty(globalThis,'document',{configurable:true,value:{getElementById:id=>id === 'send_textarea' ? f.node : null}});
    t.after(() => {
        if (before) Object.defineProperty(globalThis,'document',before);
        else delete globalThis.document;
    });
    const args = {assertActive(){}, blocks:async() => () => f.registry};
    const writing = await bindServices({permissions:['input','protectInput']},{},args);
    const plain = await bindServices({permissions:['input']},{},args);
    assert.equal(plain.host.input().body,undefined);
    const initial = writing.host.input();
    assert.equal(initial.body,'正文');
    writing.host.setInput('新正文',initial.token);
    assert.equal(plain.host.input().value,'新正文\n' + first.text);
});
