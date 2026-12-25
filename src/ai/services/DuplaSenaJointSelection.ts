// CAMINHO: src/ai/services/DuplaSenaJointSelection.ts
// DATA: 26/11/2026
// MOTIVO: Implementar a separação independente dos dois sorteios da Dupla Sena.
// RESPONSABILIDADE: Combinar rankings independentes dos dois sorteios em uma única proposta de seis dezenas.
// RESTRIÇÕES: Não treina automaticamente, não publica pesos e não autoriza produção.


export interface DuplaSenaNumberRank { number: number; rank: number; }
export interface DuplaSenaJointRank { number: number; firstRank: number; secondRank: number; rankSum: number; }
export interface DuplaSenaJointProposal { numbers: number[]; ranking: DuplaSenaJointRank[]; method: 'equal-borda-rank-sum'; }

function validateRanking(ranking: readonly DuplaSenaNumberRank[], label: string): Map<number,number> {
  if (!Array.isArray(ranking) || ranking.length !== 50) throw new Error(`[DuplaSenaJointSelection] ${label}: ranking deve conter 50 dezenas.`);
  const map = new Map<number,number>();
  for (const item of ranking) {
    if (!Number.isInteger(item.number) || item.number < 1 || item.number > 50 ||
        !Number.isInteger(item.rank) || item.rank < 1 || item.rank > 50 || map.has(item.number)) {
      throw new Error(`[DuplaSenaJointSelection] ${label}: ranking inválido ou duplicado.`);
    }
    map.set(item.number,item.rank);
  }
  if (new Set(map.values()).size !== 50) throw new Error(`[DuplaSenaJointSelection] ${label}: posições precisam ser únicas.`);
  return map;
}

/**
 * Borda de pesos iguais: soma as posições dos dois rankings, sem misturar resultados
 * históricos e sem atribuir coeficientes arbitrários aos sorteios.
 * O método é apenas uma proposta metodológica; exige walk-forward contra baselines
 * antes de qualquer uso como política de produção.
 */
export function buildDuplaSenaJointProposal(
  firstRanking: readonly DuplaSenaNumberRank[],
  secondRanking: readonly DuplaSenaNumberRank[]
): DuplaSenaJointProposal {
  const first = validateRanking(firstRanking,'primeiro sorteio');
  const second = validateRanking(secondRanking,'segundo sorteio');
  const ranking = Array.from({length:50},(_,i) => {
    const number=i+1, firstRank=first.get(number)!, secondRank=second.get(number)!;
    return {number,firstRank,secondRank,rankSum:firstRank+secondRank};
  }).sort((a,b) => a.rankSum-b.rankSum || Math.max(a.firstRank,a.secondRank)-Math.max(b.firstRank,b.secondRank) || a.number-b.number);
  return { numbers:ranking.slice(0,6).map(x=>x.number).sort((a,b)=>a-b), ranking, method:'equal-borda-rank-sum' };
}

/** CP32-05: fixed, auditable alternatives to the incumbent, compared on both draws. */
export const DUPLA_POLICIES = ['legacy','independent','first','second','pooled','first-second','second-first','first-pooled','second-pooled','first-joint','second-joint','equal-joint'] as const;
export type DuplaPolicy = typeof DUPLA_POLICIES[number];
// Individual-only policies are diagnostics for learning, never promoted as final bets.
export const DUPLA_OPERATIONAL_POLICIES: readonly DuplaPolicy[] = DUPLA_POLICIES.filter(x=>x!=='first'&&x!=='second'&&x!=='legacy');
const MIX: Record<DuplaPolicy, readonly [number,number,number]> = {
  legacy:[.5,.5,0], independent:[.5,.5,0], first:[1,0,0], second:[0,1,0], pooled:[0,0,1],
  'first-second':[.75,.25,0], 'second-first':[.25,.75,0], 'first-pooled':[.75,0,.25], 'second-pooled':[0,.75,.25],
  'first-joint':[.6,.2,.2], 'second-joint':[.2,.6,.2], 'equal-joint':[1/3,1/3,1/3]
};
/** Same scale as legacy reciprocal Borda; only the ranking strategy changes. */
export function duplaPolicyScores(first: readonly DuplaSenaNumberRank[], second: readonly DuplaSenaNumberRank[], pooled: readonly DuplaSenaNumberRank[], policy:DuplaPolicy): number[] {
  if(policy==='legacy') {
    const legacy=buildDuplaSenaJointProposal(first,second);
    const map=new Map(legacy.ranking.map(x=>[x.number,1/x.rankSum]));
    return Array.from({length:50},(_,i)=>map.get(i+1)!);
  }
  const ranks=[validateRanking(first,'primeiro sorteio'),validateRanking(second,'segundo sorteio'),validateRanking(pooled,'histórico linear')];
  const mix=MIX[policy];
  if(!mix)throw Error('Política Dupla Sena inválida');
  return Array.from({length:50},(_,i)=>1/(2*ranks.reduce((sum,r,j)=>sum+mix[j]*r.get(i+1)!,0)));
}
