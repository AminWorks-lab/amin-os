import test from 'node:test';
import assert from 'node:assert/strict';
import { readDesktop, arrangeApps } from '../ui/home.js';
import { placeTiles } from '../ui/home-layout.js';
import { tileImages, tileImageLimit } from '../ui/home-media.js';
import { tileLook, validColor, validScale, readable, textPair } from '../ui/home-tile-style.js';

const items = [{id:'desk.one',icon:'pen',enabled:true,compatible:true},
    {id:'desk.two',icon:'wave',enabled:true,compatible:true}];
const image = {id:'1'.repeat(32),kind:'image'};
test('磁贴读取只接受离散缩放、六位色值、内置图标和本机图片引用',()=>{
    const invalid = {scale:300,fill:'url(https://example.invalid/)',ink:'red',glyph:'#abc',icon:'constructor',
        image:{id:'https://example.invalid/',kind:'image'}};
    assert.deepEqual(tileLook(invalid,items),{});
    assert.deepEqual(tileLook({image:{...image,kind:'video'}},items),{});
    assert.deepEqual(tileLook({scale:70,icon:'wave',ink:'#Aa02fF',image:{...image,path:'private',url:'invalid'}},items),
        {scale:70,icon:'wave',ink:'#aa02ff',image});
    assert.equal(validScale('70'),false);
    assert.equal(validScale(125),true);
    assert.equal(validScale(71),false);
    assert.equal(validColor('#aabbcc;'),false);
    assert.equal(validColor('#fffff0'),true);
    const prefs=readDesktop({tileScale:-10,tileLooks:{'desk.one':invalid,'unknown':{scale:120}}},items);
    assert.deepEqual(prefs.tileLooks,{});
    assert.equal(prefs.tileScale,100);
});
test('统一缩放和主应用、同应用多个快捷入口分别保留外观，布局坐标不受缩放影响',()=>{
    const primary={scale:125,icon:'home',fill:'#123456',ink:'#ffffff',glyph:'#ff0000',image};
    const tiles=[{id:'desk.one',row:1,column:1,size:'wide',look:{scale:70,icon:'pin',image}},
        {id:'desk.one',row:2,column:3,look:{scale:110,image}}];
    const value=readDesktop({tileScale:85,tileLooks:{'desk.one':primary},tiles},items);
    assert.deepEqual(value.tileLooks['desk.one'],primary);
    assert.deepEqual(readDesktop(value,items),value);
    assert.deepEqual(arrangeApps(items,value).tiles.map(tile=>tile.look.scale),[70,110]);
    const slots=placeTiles(value.tiles,3);
    value.tiles[0].look={};
    value.tiles[1].look.scale=80;
    assert.deepEqual(placeTiles(value.tiles,3),slots);
    assert.equal(value.tileLooks['desk.one'].scale,125);
    assert.equal(value.tileScale,85);
    assert.equal(tileImages(value).size,1);
    delete value.tileLooks['desk.one'];
    assert.equal(tileImages(value).size,1);
    value.tiles.splice(1,1);
    assert.equal(tileImages(value).size,0);
    assert.equal(tileImageLimit,16);
});
test('深色、浅色和相近色的前景对比处理',()=>{
    assert.equal(textPair('#ffffff'),'black');
    assert.equal(textPair('#050505'),'white');
    assert.equal(readable('#111111','#fafafa'),true);
    assert.equal(readable('#777777','#747474'),false);
});
