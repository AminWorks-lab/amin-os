import test from 'node:test';
import assert from 'node:assert/strict';
import { readDesktop, groupResults } from '../ui/home.js';
import { placeTiles, readAnchor } from '../ui/home-layout.js';
import { mediaPreference, mediaKind } from '../ui/home-media.js';
import { tileSummary } from '../ui/home-live.js';

const items = [{id:'one',enabled:true,compatible:true},{id:'two',enabled:true,compatible:true}];
test('坐标和宽幅优先占位，自动项填空，不覆盖、改写或丢失冲突项', () => {
    const tiles = [{}, {row:1,column:1,size:'wide'}, {row:1,column:2}, {row:2,column:3,size:'wide'}];
    const original = structuredClone(tiles);
    const {slots,warnings} = placeTiles(tiles,3);
    assert.deepEqual(warnings,[{index:2,reason:'occupied',owner:1},{index:3,reason:'outside'}]);
    assert.deepEqual(slots.map(s=>[s.row,s.column,s.width]),[[1,3,1],[1,1,2],[2,1,1],[2,2,2]]);
    assert.deepEqual(tiles,original);
    assert.deepEqual(readAnchor({row:998,column:5}),{});
    assert.deepEqual(readAnchor({row:0,column:5}),{});
    assert.deepEqual(readAnchor({row:3,column:1.2}),{});
});

test('桌面 1–6 列重排的每块格子均在有效范围，窄屏临时折行不改原坐标', () => {
    const tiles = Array.from({length:48},(_,i)=>({
        size:i%2?'wide':'small', row:i%11+1, column:i%6+1,
    }));
    const original = structuredClone(tiles);
    for (let columns=1;columns<=6;columns++) {
        const placed = new Set();
        const { slots } = placeTiles(tiles,columns);
        assert.equal(slots.length,48);
        for (const {row,column,width} of slots) {
            assert.ok(column >= 1 && column + width - 1 <= columns && row >= 1);
            for (let i=column;i<column+width;i++) {
                const key=row+'-'+i;
                assert.ok(!placed.has(key));
                placed.add(key);
            }
        }
    }
    assert.deepEqual(tiles,original);
});

test('分组、外观与坐标只接受已知值，保留局部关闭模糊和直角，外部地址无法充当背景', () => {
    const value = readDesktop({collections:[{name:'  一起用 ',ids:['one','one','unknown','two']}],columns:6,
        radius:23,opacity:15,blur:'url(x)',spacing:'snug',finish:'shadow',tileOpacity:88,
        media:{id:'https://example.invalid/',kind:'image'},
        tiles:[{id:'two',row:3,column:4,tone:'sub',iconColor:'sky'}],
        overrides:{one:{radius:0,blur:0,opacity:90,spacing:'airy'},two:{blur:-1,theme:'bad'}}},items);
    assert.deepEqual(value.collections,[{name:'一起用',ids:['one','two']}]);
    assert.deepEqual(value.overrides.one,{theme:'',zoom:null,radius:0,blur:0,opacity:90,spacing:'airy'});
    assert.ok(!value.overrides.two);
    assert.equal(value.columns,6);
    assert.equal(value.radius,23);
    assert.equal(value.blur,0);
    assert.equal(value.opacity,100);
    assert.equal(value.finish,'shadow');
    assert.equal(value.media,null);
    assert.deepEqual(readDesktop(value,items),value);
    const id='a'.repeat(32);
    assert.deepEqual(mediaPreference({id,kind:'video',url:'data:video/mp4,anything',file:'local'}),{id,kind:'video'});
});

test('本地媒体拒绝外部文本、伪装格式、空文件、SVG 与远程播放列表', async () => {
    for (const [type,content] of [['text/html','<img>'],['image/jpeg',''],['image/svg+xml','<svg/>'],
        ['image/png','https://example.invalid/x.png'],['video/mp4','#EXTM3U'],['video/webm','<video>']]) {
        await assert.rejects(mediaKind(new Blob([content],{type})));
    }
    const jpeg = new Blob([new Uint8Array([255,216,255,224])],{type:'image/jpeg'});
    assert.equal(await mediaKind(jpeg),'image');
    const webm = new Blob([new Uint8Array([26,69,223,163])],{type:'video/webm'});
    assert.equal(await mediaKind(webm),'video');
});

test('仅汇总本次授权的完整数字，精确小数，不拼接缺项、不提取单位或截断说明里的数字', () => {
    const rows = texts => texts.map(text=>({text}));
    assert.equal(tileSummary('sum',rows(['0.1','0.2','-0.05']),3),'0.25');
    assert.equal(tileSummary('sum',rows(['9007199254740993','1']),2),'9007199254740994');
    assert.equal(tileSummary('sum',rows(['3.5','2元']),2),'');
    assert.equal(tileSummary('sum',rows(['3.5']),2),'');
    assert.equal(tileSummary('count',rows(['甲','乙']),3),'可见 2 项');
    assert.equal(tileSummary('none',rows(['1']),1),'');
    assert.equal(tileSummary('count',[],0),'');
    const [{rows:results}] = groupResults([{id:'one',ref:'spot',title:'A',text:'位置'},
        {id:'two',ref:'x',title:'B',text:'旧值'},{id:'one',ref:{},title:'C',text:'详情'}],items);
    assert.equal(results[0].ref,'spot');
    assert.equal(results[1].ref,undefined);
});
