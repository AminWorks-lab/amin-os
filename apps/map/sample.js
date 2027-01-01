import { empty, sheet, point, road, validate } from './model.js';

// A small editable atlas. All identifiers are allocated afresh on insertion.
export function harbor(newId) {
    const value=empty(), map=sheet(newId(),'沿海驿路');
    map.mode='hex';
    const west={id:newId(),name:'北岬郡',color:'#8f9466',parent:''};
    const town={id:newId(),name:'松湾镇',color:'#a88658',parent:west.id};
    map.regions.push(west,town);
    for (let y=-2;y<=2;y++) for (let x=-3;x<=3;x++) {
        const q=x-Math.floor(y/2);
        const terrain=x>=2 && y>=0 || y===2 && x>=0?'water':
            y===-2 && x<1?'mountain':(x<-1 && y<1 || x===-1 && y===-1)?'forest':
            x===0&&y===0?'city':x===1&&y>=0?'sand':'plain';
        map.cells.push({x:q,y,terrain,region:terrain==='water'?'':Math.abs(x)<=1 && Math.abs(y)<=1?town.id:west.id,
            note:x===1&&y===1?'潮落时可以步行穿过浅滩。':''});
    }
    for (const [name,x,y,type,description] of [
        ['钟楼',0,0,'广场','镇中心。每到整点，钟声都能传到码头。'],
        ['松林驿',-2,0,'驿站','进山前最后一处换马的地方。'],
        ['北关',1,-2,'关隘','旧石道沿山脊延伸。'],
        ['东港',1,1,'码头','进入港区子图查看泊位。'],
        ['灯塔',3,-1,'地标','从塔顶能看到海湾的全貌。'],
        ['坡下村',-2,2,'村落','渔市通常在日出前开张。'],
    ]) map.nodes.push({...point(newId(),name,x,y),type,description});
    value.current=map.nodes[0].id;
    for (const [a,b,name,km,oneWay=false,blocked=false] of [
        [0,1,'林荫道',1.2],[1,2,'旧石道',3,false,true],[0,2,'北街',2.1],
        [0,3,'船街',.8],[3,4,'滨海路',2.3],[2,4,'山径',2.5,true],[1,5,'下坡路',1.6],[5,3,'堤岸',1.9],
    ]) map.edges.push({...road(newId(),map.nodes[a].id,map.nodes[b].id),name,km,oneWay,blocked});
    const port={...sheet(newId(),'港区'),parent:map.id,gate:map.nodes[3].id,mode:'square'};
    port.nodes.push(point(newId(),'票亭',0,0),point(newId(),'浮桥',2,0),point(newId(),'船坞',2,-2));
    port.edges.push({...road(newId(),port.nodes[0].id,port.nodes[1].id),km:.12},road(newId(),port.nodes[1].id,port.nodes[2].id));
    value.maps.push(map,port);
    validate(value);
    return value;
}
