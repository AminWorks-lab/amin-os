import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog } from '../catalog.js';
import { readDesktop } from '../ui/home.js';
import { arrangeStart, bottom, changeCell, dimensions, fitStart, gap, maxRows,
    overlaps, pack, persistStart, readStart, sizes } from '../ui/start-layout.js';

const apps = catalog.map(e=>e.manifest).sort((a,b)=>a.start.rank-b.start.rank);
const plain = readStart(null, apps);
const empty = () => arrangeStart(apps, plain);
function verify({ columns, cells }) {
    assert.equal(new Set(cells.map(t=>t.id)).size, cells.length);
    for (const [i, tile] of cells.entries()) {
        const [w,h] = dimensions(tile.size);
        assert.ok(tile.x >= 0 && tile.y >= 0 && tile.x + w <= columns && tile.y + h <= maxRows, tile.id);
        assert.ok(!cells.slice(i+1).some(other=>overlaps(tile,other)),tile.id);
    }
}
test('开始屏沿用原来的四组宽窄配对、颜色与间隔，不依赖首个安装的应用',()=>{
    const {cells}=empty();
    assert.deepEqual(cells.slice(0,8).map(t=>t.id.split('.')[1]),
        ['characters','inventory','scene','journal','map','status','effects','relationships']);
    for (let i=0;i<8;i++) {
        const t=cells[i];
        assert.equal(t.x, i%2 ? 4 : 0);
        assert.equal(t.y, i-i%2);
        assert.equal(t.size, i%2 ? 'medium' : 'wide');
    }
    assert.equal(apps[0].start.fill,'#356099');
    assert.equal(apps.find(t=>t.id==='amin.writing').start.fill,'#A04722');
    for (const width of [213,300,418,1060]) for (const columns of [4,6]) for (const scale of [70,85,100]) {
        const unit=fitStart(width,columns,scale);
        assert.ok(unit>0 && unit<=96 && unit*columns+gap*(columns-1)<=width+.001);
    }
    assert.equal(fitStart(418,6,100),388/6);
});
test('八种尺寸在四列和六列都可以编辑，相邻位置不重叠，配置读取幂等',()=>{
    for (const count of [4,6]) {
        let layout=arrangeStart(apps,{...plain,columns:count});
        const prior=JSON.stringify(layout);
        const original=layout;
        for (let index=0;index<112;index++) {
            const tile=layout.cells[index%apps.length];
            const size=Object.keys(sizes)[Math.floor(index/3)%8];
            layout=changeCell(layout,tile.id,{size});
            layout=changeCell(layout,tile.id,{x:index%count,y:index%17});
            verify(layout);
            assert.deepEqual(arrangeStart(apps,readStart(layout,apps)),layout);
        }
        assert.equal(JSON.stringify(original),prior);
        assert.equal(layout.cells.length,apps.length);
        assert.equal(changeCell(layout,layout.cells[0].id,{x:-1}),layout);
        assert.equal(changeCell(layout,layout.cells[0].id,{y:256}),layout);
    }
});
test('调整大小仅重排受影响的格子，同尺寸可互换，空位可保留，新应用从下方加入',()=>{
    const items=apps.slice(0,6).map(app=>({...app,start:{size:'medium'}}));
    const start=arrangeStart(items,plain);
    const [a,b,...rest]=start.cells;
    const swapped=changeCell(start,a.id,{x:b.x,y:b.y});
    assert.deepEqual(swapped.cells[0],{...a,id:b.id});
    assert.deepEqual(swapped.cells[1],{...b,id:a.id});
    assert.deepEqual(swapped.cells.slice(2),rest);
    const moved=changeCell(swapped,a.id,{x:1,y:11});
    const larger=arrangeStart([...items,apps[7]],moved);
    assert.ok(larger.cells.at(-1).y>=bottom(moved.cells));
    assert.deepEqual(larger.cells.slice(0,-1),moved.cells);
    const visible=arrangeStart(items.slice(1),moved);
    const stored=persistStart(visible,moved);
    assert.deepEqual(arrangeStart(items,stored),moved);
});
test('损坏位置、重复和未知应用不能扩张网格。普通整理桌面保留布局、楼层选项与名称',()=>{
    const id=apps[0].id;
    const raw={columns:100,scale:0,cells:[{id,size:'small',x:200,y:0,label:' 我的 '},
        {id,size:'wide',x:0,y:0},{id:'@market',size:'tall',x:4,y:0},{id:apps[1].id,size:'__proto__'},
        {id:'amin.notInstalled',x:0,y:0,size:'small'},null]};
    const result=readDesktop({start:raw,floorWindows:false},apps);
    assert.deepEqual(result.start,{columns:6,scale:100,cells:[
        {id,size:'small',label:'我的'},{id:'@market',size:'tall',x:4,y:0}]});
    assert.ok(result.floorWindows);
    assert.equal(result.floorMode,'inline');
    const changed=readDesktop({...result,floorMode:'window'},apps);
    assert.deepEqual(changed.start,result.start);
    assert.equal(changed.floorWindows,false);
    verify({columns:4,cells:pack(result.start.cells,4)});
});
test('所有声明可用正文提示的内置应用都实际提供对应模型能力',async()=>{
    for(const pkg of catalog.filter(p=>p.loadModel)) {
        const model=await pkg.loadModel();
        assert.equal(!!pkg.manifest.promptSource,!!(model.reminders||model.replacements),pkg.manifest.id);
    }
});
