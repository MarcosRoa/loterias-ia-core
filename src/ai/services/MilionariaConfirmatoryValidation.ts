/**
 * CP-17K — confirmação independente dos candidatos exploratórios da +Milionária.
 * Usa teste exato dos sinais pareados e correção Holm-Bonferroni sobre a família
 * completa de candidatos pré-selecionados. Sem holdout futuro independente, bloqueia aprovação.
 */
import type { GlobalWeightEngine } from './GlobalProvisionalWeightCatalog';
import type { PeriodKey } from '../config/periods';
import type { MilionariaTrainingDimension } from './MilionariaIndependentTraining';

export interface MilionariaConfirmatoryObservation { candidateScore:number; baselineScore:number; }
export interface MilionariaConfirmatoryEvidence {
  dimension:MilionariaTrainingDimension; engine:GlobalWeightEngine; period:PeriodKey;
  exploratoryDatasetHash:string; confirmationDatasetHash:string; exploratoryReferenceDate:string;
  confirmationStartDate:string; observations:MilionariaConfirmatoryObservation[];
}
export interface MilionariaConfirmatoryResult {
  dimension:MilionariaTrainingDimension; engine:GlobalWeightEngine; period:PeriodKey;
  wins:number; losses:number; ties:number; nonTied:number; pValue:number|null;
  adjustedPValue:number|null; status:'confirmed'|'not-confirmed'|'insufficient-evidence'|'invalid-evidence';
  reason:string;
}
export interface MilionariaConfirmatoryReport {
  schemaVersion:'1.0.0'; lottery:'milionaria'; generatedAt:string;
  explorationReferenceDate:string; candidateFamilySize:number; evaluated:number;
  independentDatasetProvided:boolean; confirmationPerformed:boolean;
  alpha:number; multipleComparisonMethod:'Holm-Bonferroni';
  confirmed:number; notConfirmed:number; insufficientEvidence:number; invalidEvidence:number;
  publicationPerformed:false; activationPerformed:false; blockers:string[];
  results:MilionariaConfirmatoryResult[];
}
const MIN_NON_TIED=30;
const KEY=(x:{dimension:MilionariaTrainingDimension;engine:GlobalWeightEngine;period:PeriodKey})=>`${x.dimension}|${x.engine}|${x.period}`;
function exactSignP(wins:number,losses:number):number {
  const n=wins+losses;if(!n)return 1;
  let term=Math.pow(.5,n),sum=term;
  for(let k=1;k<=losses;k++){term*=((n-k+1)/k);sum+=term;}
  return Math.min(1,sum);
}
function holm(items:Array<{index:number;p:number}>,familySize:number):Map<number,number>{
  const sorted=[...items].sort((a,b)=>a.p-b.p),adjusted=new Map<number,number>();let running=0;
  sorted.forEach((item,i)=>{const value=Math.min(1,(familySize-i)*item.p);running=Math.max(running,value);adjusted.set(item.index,running);});
  return adjusted;
}
function validDate(s:string):boolean{return /^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'));}
export class MilionariaConfirmatoryValidation {
  static executar(options:{explorationReferenceDate:string;candidateKeys:Array<{dimension:MilionariaTrainingDimension;engine:GlobalWeightEngine;period:PeriodKey}>;evidence?:MilionariaConfirmatoryEvidence[];alpha?:number}):MilionariaConfirmatoryReport {
    const alpha=options.alpha??.05;
    if(!(alpha>0&&alpha<1))throw new Error('[CP-17K] alpha deve estar entre 0 e 1.');
    const candidates=options.candidateKeys,unique=new Set(candidates.map(KEY));
    if(!candidates.length||unique.size!==candidates.length)throw new Error('[CP-17K] Família de candidatos vazia ou com chaves duplicadas.');
    const evidence=options.evidence??[],byKey=new Map(evidence.map(e=>[KEY(e),e]));
    if(byKey.size!==evidence.length)throw new Error('[CP-17K] Evidências duplicadas para o mesmo contexto.');
    const results:MilionariaConfirmatoryResult[]=candidates.map(candidate=>{
      const e=byKey.get(KEY(candidate));
      const base={dimension:candidate.dimension,engine:candidate.engine,period:candidate.period,wins:0,losses:0,ties:0,nonTied:0,pValue:null as number|null,adjustedPValue:null as number|null};
      if(!e)return {...base,status:'insufficient-evidence' as const,reason:'Sem conjunto confirmatório independente fornecido.'};
      if(!/^[a-f0-9]{64}$/i.test(e.exploratoryDatasetHash)||!/^[a-f0-9]{64}$/i.test(e.confirmationDatasetHash)||e.exploratoryDatasetHash===e.confirmationDatasetHash||!validDate(e.exploratoryReferenceDate)||!validDate(e.confirmationStartDate)||e.exploratoryReferenceDate!==options.explorationReferenceDate||e.confirmationStartDate<=e.exploratoryReferenceDate||!Array.isArray(e.observations)||e.observations.some(o=>!Number.isFinite(o.candidateScore)||!Number.isFinite(o.baselineScore)))return {...base,status:'invalid-evidence' as const,reason:'Fingerprint, datas, independência temporal ou observações inválidas.'};
      let wins=0,losses=0,ties=0;
      for(const o of e.observations){if(o.candidateScore>o.baselineScore)wins++;else if(o.candidateScore<o.baselineScore)losses++;else ties++;}
      const nonTied=wins+losses,pValue=exactSignP(wins,losses);
      if(nonTied<MIN_NON_TIED)return {...base,wins,losses,ties,nonTied,pValue,status:'insufficient-evidence' as const,reason:`Exige pelo menos ${MIN_NON_TIED} observações não empatadas.`};
      return {...base,wins,losses,ties,nonTied,pValue,status:'not-confirmed' as const,reason:'Aguardando correção de múltiplas comparações.'};
    });
    const eligible=results.map((r,index)=>({r,index})).filter(x=>x.r.pValue!==null&&x.r.status==='not-confirmed');
    const adjusted=holm(eligible.map(x=>({index:x.index,p:x.r.pValue!})),candidates.length);
    for(const item of eligible){const r=results[item.index],adj=adjusted.get(item.index)!;results[item.index]={...r,adjustedPValue:adj,status:adj<=alpha&&r.wins>r.losses?'confirmed':'not-confirmed',reason:adj<=alpha&&r.wins>r.losses?'Critério confirmatório atendido após Holm-Bonferroni.':'Não atingiu significância familiar após Holm-Bonferroni.'};}
    const count=(s:MilionariaConfirmatoryResult['status'])=>results.filter(r=>r.status===s).length;
    const independentDatasetProvided=eligible.length>0;
    const blockers:string[]=[];
    if(!independentDatasetProvided)blockers.push('Nenhum conjunto futuro independente foi fornecido; confirmação estatística não executada.');
    if(results.length!==candidates.length)blockers.push('Família confirmatória incompleta.');
    if(count('insufficient-evidence'))blockers.push(`${count('insufficient-evidence')} candidatos sem evidência confirmatória suficiente.`);
    if(count('invalid-evidence'))blockers.push(`${count('invalid-evidence')} evidências inválidas ou não independentes.`);
    blockers.push('A confirmação estatística não publica nem ativa pesos; aprovação operacional exige etapa explícita posterior.');
    return {schemaVersion:'1.0.0',lottery:'milionaria',generatedAt:new Date().toISOString(),explorationReferenceDate:options.explorationReferenceDate,candidateFamilySize:candidates.length,evaluated:eligible.length,independentDatasetProvided,confirmationPerformed:eligible.length>0,alpha,multipleComparisonMethod:'Holm-Bonferroni',confirmed:count('confirmed'),notConfirmed:count('not-confirmed'),insufficientEvidence:count('insufficient-evidence'),invalidEvidence:count('invalid-evidence'),publicationPerformed:false,activationPerformed:false,blockers,results};
  }
}
