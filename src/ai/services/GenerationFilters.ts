/** CP31-PROD-01 | Contrato explícito dos únicos filtros efetivamente consumidos pela geração. */
import { normalizePeriod } from '../config/periods';
export function validateGenerationFilters(filters:unknown,period?:unknown,dispersao?:unknown):string|null {
    if(filters===undefined)return null;
    if(!filters||typeof filters!=='object'||Array.isArray(filters)||![Object.prototype,null].includes(Object.getPrototypeOf(filters)))return 'filters deve ser um objeto com periodo e/ou dispersao.';
    const f=filters as Record<string,unknown>;
    for(const key of Object.keys(f))if(!['periodo','dispersao','monthlyFilter'].includes(key))return `Filtro não suportado: ${key}.`;
    if(f.periodo!==undefined){try{const normalized=normalizePeriod(f.periodo);if(period!==undefined&&normalizePeriod(period)!==normalized)return 'filters.periodo diverge de period.';}catch{return 'filters.periodo inválido.';}}
    if(f.dispersao!==undefined&&(typeof f.dispersao!=='number'||!Number.isFinite(f.dispersao)||f.dispersao<0||f.dispersao>100))return 'filters.dispersao deve ser um número entre 0 e 100.';
    if(dispersao!==undefined&&f.dispersao!==undefined&&f.dispersao!==dispersao)return 'filters.dispersao diverge de dispersao.';
    return null;
}
