import { checkLive, ensure, uniqueId } from '../../core/guard.js';
import { selection } from '../../host/selection.js';
import { content, locate, parts } from './model.js';

const expired='楼层或候选已改变，请重新核对记录。';
const conflict='已保存的进度发生变化，请刷新状态再查看记录。';

// A history panel may be opened from an older row. Bind the complete selected
// path only on explicit navigation, separately from the editor's source ticket.
export function createFloorRecords({owner,scope,check,model,snapshot,storage,signal}) {
    let current;
    function clear() {
        current?.unwatch?.();
        current=null;
        signal?.removeEventListener('abort',clear);
    }
    function list() {
        clear();
        checkLive(signal);
        check();
        const ticket=selection(scope);
        const {graph,meta}=snapshot;
        ensure(graph?.key===scope.key,'EXPIRED',expired);
        const {chat}=scope.context();
        const rows=[], versions=new Map(), prefix=uniqueId();
        // locate follows parent *versions* as well as message hashes. A rewrite
        // of an ancestor invalidates all previous descendants, even identical text.
        const heads=[];
        for (let node=locate(graph,ticket.tokens).node;node>0;node=graph.nodes[node].parent) {
            heads.push(graph.nodes[node].head);
        }
        let revision=graph.nodes[0].head;
        for (let index=0;index<=ticket.end;index++) {
            const row=chat[index];
            if (!row || row.is_system) continue;
            // A path not materialized yet inherits the last matching version.
            if (heads.length) revision=heads.pop();
            const key=prefix+'-'+index;
            const label='第 '+(index+1)+' 楼 · 候选 '+((row.swipe_id??0)+1)+'/'+(row.swipes?.length || 1);
            rows.push({key,index,label});
            versions.set(key,revision);
        }
        function verify() {
            checkLive(signal);
            check();
            ensure(current?.versions===versions && graph.key===scope.key,'EXPIRED',expired);
            ensure(snapshot.graph===graph && snapshot.meta?.digest===meta?.digest,'CONFLICT',conflict);
            ticket.assertActive();
        }
        // A historical editor's own ticket stops at its source row. During
        // browsing, also detect silent candidate changes further down the chat.
        current={verify,versions,unwatch:scope.observeSelection?.(ticket.assertActive)};
        signal?.addEventListener('abort',clear,{once:true});
        verify();
        return rows;
    }
    async function read(key) {
        ensure(current?.versions.has(key),'EXPIRED',expired);
        const {verify,versions}=current;
        verify();
        // The graph was already decoded and validated by the workspace. Check
        // its on-disk revision without decoding every application's data again.
        const stored=await storage.load(scope.key,signal);
        verify();
        ensure(stored?.key===scope.key && stored.apps?.[owner]?.enabled,'UNAVAILABLE','应用或聊天已变化，请重新打开。');
        ensure(stored.progress?.digest===snapshot.meta?.digest,'CONFLICT',conflict);
        const version=versions.get(key), {graph}=snapshot;
        const value=parts(graph,version)[owner]===undefined ? null : content(graph,version,owner,model);
        return {value,verify};
    }
    return Object.freeze({list,read,clear});
}
