// These are existing, model-declared targets. A new command type, a balance,
// a location change or a structured edit must not silently become a field.
function eligible(owner, target, bodies) {
    if (target.manualOnly || !['text','number'].includes(target.kind)) return false;
    const id = target.id;
    switch (owner) {
        case 'amin.characters':
            return !target.hint && /^(age|identity|personality|status|appearance|wear|skills):/u.test(id);
        case 'amin.relationships':
            return !target.hint && /^(attitude|notes):/u.test(id);
        case 'amin.scene':
            return /:(description|people|weather|objects)$/u.test(id);
        case 'amin.journal':
            return bodies.has(id);
        case 'amin.inventory':
            return id.endsWith('.quantity');
        case 'amin.information':
            return target.kind === 'text';
        case 'amin.organizations':
            return /:(date|situation)$/u.test(id) && !id.includes(':metric:');
        default:
            return false;
    }
}

export function initializationFields(owner, targets, value) {
    const bodies = owner === 'amin.journal' ? new Set(value.records
        .filter(r => ['task','clue','fact','hook'].includes(r.kind))
        .map(r => r.id + ':body')) : null;
    return [...targets].filter(t => eligible(owner, t, bodies)).map(t => t.id);
}

export const blankField = value => typeof value === 'string' && !value.trim();
