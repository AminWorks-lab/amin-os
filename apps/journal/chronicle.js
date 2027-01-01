// Preferences follow this chat. Older records keep their original interval
// until the user explicitly saves a shared schedule for this app.
export function chronicleSettings(options) {
    const {preferences,value}=options;
    const snapshot=!options.readOnly && preferences?.read?.();
    const saved=snapshot?.value?.chronicle;
    const current={start:saved?.start??value.start,every:saved?.every??value.every,instruction:saved?.instruction??''};
    const valid=()=>Number.isInteger(current.start) && current.start>=1 && current.start<=10000000 &&
        Number.isInteger(current.every) && current.every>=1 && current.every<=20 &&
        typeof current.instruction==='string' && current.instruction.length<=4000;
    const persistent=!!(snapshot && preferences.write);
    let version=snapshot?.version,writing=false,savedInstruction=current.instruction;
    function check(){
        if(!valid())throw Error('请核对开始楼层、每段楼层数（1–20）和整理要求（最多 4000 字）。');
        if(writing)throw Error('正在保存整理设置，请稍后再试。');
        if(persistent && preferences.read().version!==version)throw Error('本聊天的整理设置已变更，请重新打开档案。');
    }
    async function save(){
        check();
        options.assertActive?.();
        const next={...current};
        writing=true;
        try{
            const result=await preferences.write({...snapshot.value,chronicle:next},version);
            version=result.version;
            savedInstruction=next.instruction;
            return Object.keys(next).every(key=>next[key]===current[key]);
        }finally{writing=false;}
    }
    return {current,valid,check,persistent,save,savedInstruction:()=>savedInstruction};
}
