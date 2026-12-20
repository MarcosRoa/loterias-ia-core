/** CP31-PROD-02 | Validação tipada e snapshot único por geração. */
/** CP31-PROD-01 | Geração vinculada à referência por snapshot e códigos de falha operacional. */
/** CAMINHO: src/ai/index.ts | PACOTE: CP30.3-B-REV1 | FINALIDADE: integração empírica descritiva no fluxo nativo. */
/** CP-29C-C | 11/12/2026
 * CAMINHO: src/ai/index.ts
 * MOTIVO: Fazer o orquestrador reconhecer Loteca como modalidade treinável, porém excluída da geração.
 * RESPONSABILIDADE: Retornar LOTTERY_GENERATION_DISABLED antes de CSV, motores, créditos e proveniência.
 */
/** CP-25 | 2026-12-06 | Gera envelope de proveniência por execução e vincula hash/índice a cada jogo retornado. */
/**
 * ATUALIZAÇÃO CP14 — 19/11/2026
 * MOTIVO: Expor a análise estatística das três colunas da Loteca no módulo público de IA.
 * RESPONSABILIDADE: Disponibilizar o contrato de análise por colunas sem acoplar dados de partidas ou clubes.
 */
// ============================================
// CAMINHO: src/ai/index.ts
// DATA: 11/11/2026
// MOTIVO: Garantir que generate e predict encaminhem o filtro canônico ao motor correto.
// PACOTE: 017 — Roteamento de conhecimento por período.
// ============================================
// ============================================
// CAMINHO: src/ai/index.ts
// DATA: 11/11/2026
// MOTIVO: Remover métricas que não representam desempenho preditivo observado e padronizar a evidência entregue pelo motor.
// ============================================
// IMPLEMENTA:
// - Orquestra geração, análise e predição do Core.
// - Propaga evidência não avaliada e diagnóstico estrutural sem percentual preditivo.
// ============================================
// ============================================
// CAMINHO: src/ai/index.ts
// DATA DE CRIAÇÃO/ATUALIZAÇÃO: 2026-10-25
// STATUS: IMPLEMENTADO — TESTES DE CONTRATO APROVADOS; BUILD INTEGRAL PENDENTE
// VERSÃO: 3.2.0
// ============================================
// 
// SEÇÃO 1: IMPORTS
// SEÇÃO 2: INTERFACES E TIPOS
// SEÇÃO 3: CONFIGURAÇÕES DAS LOTERIAS
// SEÇÃO 4: ORQUESTRADOR
// SEÇÃO 5: EXPORTS
// ============================================

// ============================================
// SEÇÃO 1: IMPORTS
// ============================================

import { EngineFactory } from './factory/EngineFactory';
import { randomBytes } from 'node:crypto';
import { fingerprintDataset } from './services/DatasetFingerprint';
import { withGenerationProvenance, type GenerationProvenance } from './services/GenerationProvenance';
import { persistGenerationProvenance } from './services/GenerationProvenanceLedger';
import { FrequencyAnalyzer } from './analysis/FrequencyAnalyzer';
import { DelayAnalyzer } from './analysis/DelayAnalyzer';
import { DispersionAnalyzer } from './analysis/DispersionAnalyzer';
import { PatternAnalyzer } from './analysis/PatternAnalyzer';
import { ProbabilityAnalyzer } from './analysis/ProbabilityAnalyzer';
import { withEmpiricalReference, EmpiricalReferenceError } from './services/EmpiricalReferenceRuntime';
import { OperationalStorageError } from './services/OperationalPaths';
import { validateGenerationFilters } from './services/GenerationFilters';
import { JogoGerado } from './engines/BaseEngine';
import { CsvLoader } from '../services/CsvLoader';
import type { LotteryDataset } from '../services/CsvLoader';
import { PeriodContext } from '../services/PeriodContext';
import { normalizePeriod } from './config/periods';
import { getLotteryExecutionPolicy } from './services/LotecaProductionPolicy';
import { withEnginePeriod } from './services/EngineRuntimeContext';
import { DataQualityAnalyzer } from './evaluation/DataQualityAnalyzer';
import type { PredictionEvidence } from './evaluation/PredictionEvidence';
export type { PredictionEvidence } from './evaluation/PredictionEvidence';

// ============================================
// SEÇÃO 2: INTERFACES E TIPOS
// ============================================

function isWeightFailure(error:unknown):boolean {
  return error instanceof Error && /\[(?:WeightRegistry|EngineRuntimeWeightResolver|GlobalProvisionalWeightCatalog|SuperSetePositionalWeightRegistry|SuperSeteEngineParameters|TimemaniaRuntimeWeightAdapter|PeriodEngineWeightAdapter|MilionariaTrevoWeightRegistry|SuperSeteWeights|TimemaniaWeights|TimemaniaRuntime|DuplaSenaRuntimeWeights|LotomaniaProvisionalWeightRegistry|MilionariaTrevoWeights)\]/.test(error.message);
}

export interface GenerateParams {
  lotteryType: string;
  count: number;
  method?: string;
  userId?: string | null;
  isPro?: boolean;
  /** Compatibilidade com chamadas antigas; generate() usa o CSV oficial filtrado. */
  history?: any[];
  extraNumbers?: number;
  period?: string | number;
  dispersao?: number;
  filters?: any;
  dadosExtras?: any[];
  /** Seed opcional para reproduzir a geração; quando omitida, é gerada criptograficamente. */
  seed?: number;
}

export interface AnalyzeParams {
  lotteryType: string;
  history: any[];
}

export interface PredictParams {
  lotteryType: string;
  history: any[];
  count: number;
  /** Período dos dados recebidos; o chamador deve fornecer history já filtrado. */
  period?: string | number;
}

export interface GenerateResult {
  success: boolean;
  method?: string;
  lotteryType?: string;
  count?: number;
  games?: JogoGerado[];
  analysis?: any;
  /** Campo legado; sempre null enquanto não houver evidência Walk-Forward validada. */
  confidence?: null;
  predictionEvidence?: PredictionEvidence;
  engineName?: string;
  explanation?: string[];
  creditsSpent?: number;
  creditsRemaining?: number;
  iaUsed?: boolean;
  totalHistorico?: number;
  error?: string;
  errorCode?: 'PERIOD_REQUIRED' | 'PERIOD_UNAVAILABLE' | 'PERIOD_INSUFFICIENT_DATA' | 'LOTTERY_GENERATION_DISABLED' | 'MONTHLY_FILTER_DISABLED' | 'EMPIRICAL_REFERENCE_INVALID' | 'CSV_DATA_INVALID' | 'GENERATION_LEDGER_FAILURE' | 'RUNTIME_WEIGHT_FAILURE' | 'FILTERS_INVALID' | 'LOTTERY_INVALID' | 'METHOD_INVALID' | 'METHOD_UNAVAILABLE' | 'PERIOD_INVALID' | 'COUNT_INVALID' | 'SEED_INVALID' | 'EXTRA_NUMBERS_INVALID' | 'DISPERSION_INVALID' | 'REQUEST_INVALID' | 'GENERATION_INTERNAL_FAILURE' | 'OPERATIONAL_STORAGE_UNAVAILABLE';
  periodAvailability?: {
    status: 'insufficient-history' | 'insufficient-data';
    lotteryType: string;
    period: string;
    requestedStartDate: string | null;
    historyFirstDate: string | null;
    historyLastDate: string | null;
    minimumAvailableDate: string | null;
  };
  timestamp?: string;
  generationProvenance?: GenerationProvenance;
}

// ============================================
// SEÇÃO 3: CONFIGURAÇÕES DAS LOTERIAS
// ============================================

const LOTTERY_CONFIGS: Record<string, any> = {
  megasena: { 
    nome: 'Mega-Sena', 
    lotteryType: 'megasena',
    maxNumero: 60, 
    numerosPadrao: 6, 
    incluirZero: false, 
    temDispersao: true 
  },
  quina: { 
    nome: 'Quina', 
    lotteryType: 'quina',
    maxNumero: 80, 
    numerosPadrao: 5, 
    incluirZero: false, 
    temDispersao: true 
  },
  lotofacil: { 
    nome: 'Lotofácil', 
    lotteryType: 'lotofacil',
    maxNumero: 25, 
    numerosPadrao: 15, 
    incluirZero: false, 
    temDispersao: true 
  },
  lotomania: { 
    nome: 'Lotomania', 
    lotteryType: 'lotomania',
    maxNumero: 99, 
    numerosPadrao: 20, 
    incluirZero: true, 
    temDispersao: true 
  },
  duplasena: { 
    nome: 'Dupla Sena', 
    lotteryType: 'duplasena',
    maxNumero: 50, 
    numerosPadrao: 6, 
    incluirZero: false, 
    temDispersao: true 
  },
  timemania: { 
    nome: 'Timemania', 
    lotteryType: 'timemania',
    maxNumero: 80, 
    numerosPadrao: 7, 
    incluirZero: false, 
    temDispersao: true, 
    temTime: true 
  },
  milionaria: { 
    nome: '+Milionária', 
    lotteryType: 'milionaria',
    maxNumero: 50, 
    numerosPadrao: 6, 
    incluirZero: false, 
    temDispersao: true, 
    temTrevos: true 
  },
  loteca: { 
    nome: 'Loteca', 
    lotteryType: 'loteca',
    maxNumero: 3, 
    numerosPadrao: 14, 
    incluirZero: true, 
    temDispersao: false 
  },
  diadesorte: { 
    nome: 'Dia de Sorte', 
    lotteryType: 'diadesorte',
    maxNumero: 31, 
    numerosPadrao: 7, 
    incluirZero: false, 
    temDispersao: true, 
    temMes: true 
  },
  supersete: { 
    nome: 'Super Sete', 
    lotteryType: 'supersete',
    maxNumero: 9, 
    numerosPadrao: 7, 
    incluirZero: true, 
    temDispersao: true 
  }
};

// ============================================
// SEÇÃO 4: ORQUESTRADOR
// ============================================

class IAOrchestrator {
  /** Diagnósticos estruturais do histórico; não calculam desempenho preditivo. */
  private dataQualityAnalyzer: DataQualityAnalyzer;

  constructor() {
    this.dataQualityAnalyzer = new DataQualityAnalyzer();
  }

  // ============================================
  // MÉTODO: GERAR JOGOS
  // ============================================

  /**
   * Gera jogos usando a engine especificada
   * 
   * A engine retorna evidência explícita. Sem relatório Walk-Forward validado, confidence permanece null.
   */
  async generate(params: GenerateParams): Promise<GenerateResult> {
    try {
      const { 
        lotteryType, 
        count, 
        method = 'hybrid', 
        userId, 
        isPro = false, 
        history = [],
        extraNumbers = 0,
        period: requestedPeriod,
        dispersao = 15,
        filters = {}
      } = params;
      
      // ============================================
      // VALIDAÇÕES INICIAIS
      // ============================================
      if ((params as GenerateParams & { monthlyFilter?: unknown }).monthlyFilter !== undefined ||
          (filters && typeof filters === 'object' && (filters as Record<string, unknown>).monthlyFilter !== undefined)) {
        return { success: false, lotteryType, errorCode: 'MONTHLY_FILTER_DISABLED', error: 'Filtros mensais 1m/3m/6m foram desativados. Use somente 1y, 3y, 5y, 7y, 9y ou all.' };
      }
      const filterError=validateGenerationFilters(filters,requestedPeriod,params.dispersao);
      if(filterError)return {success:false,lotteryType,errorCode:'FILTERS_INVALID',error:filterError};
      const config = Object.prototype.hasOwnProperty.call(LOTTERY_CONFIGS,lotteryType) ? LOTTERY_CONFIGS[lotteryType] : undefined;
      if (!config) {
        return { 
          success: false, 
          errorCode: 'LOTTERY_INVALID', error: `Loteria ${lotteryType} não encontrada` 
        };
      }

      // Loteca é reconhecida para treinamento/auditoria, mas não participa da geração.
      // O bloqueio ocorre antes de CSV, créditos, motores e persistência de proveniência.
      const executionPolicy = getLotteryExecutionPolicy(lotteryType);
      if (!executionPolicy.generationEnabled) {
        return {
          success: false,
          lotteryType,
          errorCode: 'LOTTERY_GENERATION_DISABLED',
          error: executionPolicy.reason
        };
      }

      if (requestedPeriod === undefined || requestedPeriod === null || requestedPeriod === '') {
        return {
          success: false,
          lotteryType,
          errorCode: 'PERIOD_REQUIRED',
          error: 'Informe explicitamente o período da geração: 1y, 3y, 5y, 7y, 9y ou all. O sistema não seleciona all silenciosamente.'
        };
      }

      if(typeof method!=='string'||typeof isPro!=='boolean')return {success:false,lotteryType,errorCode:'REQUEST_INVALID',error:'Método e plano inválidos.'};
      const maxCount=lotteryType==='supersete'&&method==='specialist'?100:50;
      if(!Number.isSafeInteger(count)||count<1||count>maxCount)return {success:false,lotteryType,errorCode:'COUNT_INVALID',error:`Quantidade deve ser entre 1 e ${maxCount}.`};
      if(typeof dispersao!=='number'||!Number.isFinite(dispersao)||dispersao<0||dispersao>100)return {success:false,lotteryType,errorCode:'DISPERSION_INVALID',error:'Dispersão deve ser um número entre 0 e 100.'};
      if(params.seed!==undefined&&(!Number.isSafeInteger(params.seed)||params.seed<0||params.seed>0xffffffff))return {success:false,lotteryType,errorCode:'SEED_INVALID',error:'Seed deve ser inteiro entre 0 e 2^32-1.'};
      if(!Number.isSafeInteger(extraNumbers)||extraNumbers<0||extraNumbers>config.maxNumero+(config.incluirZero?1:0)||(lotteryType==='supersete'&&extraNumbers!==0&&extraNumbers!==7))return {success:false,lotteryType,errorCode:'EXTRA_NUMBERS_INVALID',error:'Quantidade de dezenas inválida para a modalidade.'};
      // Valida método
      const engineInfo = EngineFactory.getEngineInfo(method, isPro);
      if (!engineInfo) {
        return {
          success: false,
          errorCode: 'METHOD_INVALID', error: `Método "${method}" não encontrado. ` +
                 `Métodos disponíveis: ${EngineFactory.getTiposFormatados()}`
        };
      }

      // Verifica disponibilidade
      if (!EngineFactory.isEngineDisponivel(method, isPro)) {
        return {
          success: false,
          errorCode: 'METHOD_UNAVAILABLE', error: `Método "${method}" não disponível para o plano atual`
        };
      }

      // ============================================
      // NORMALIZAR PERÍODO CANÔNICO
      // ============================================
      let period: ReturnType<typeof normalizePeriod>;
      try {
        period = normalizePeriod(requestedPeriod);
      } catch (periodError: any) {
        return {
          success: false,
          errorCode:'PERIOD_INVALID', error: periodError?.message || 'Filtro de período inválido.'
        };
      }

      console.log(`🧠 Gerando ${count} jogos para ${config.nome}`);
      console.log(`   Método: ${method}`);
      console.log(`   Período: ${period}`);
      console.log(`   Dispersão: ${dispersao}`);
      console.log(`   Plano: ${isPro ? 'PRO' : 'Free'}`);

      // ============================================
      // CARREGAR DATASET
      // ============================================
      let dataset: LotteryDataset;
      let sourceBytes: Buffer;

      // A geração de produção sempre usa o CSV oficial do núcleo Railway.
      // O histórico recebido no body permanece no tipo por compatibilidade com
      // chamadores antigos, mas não pode contornar o filtro temporal oficial.
      try {
        console.log(`   Carregando CSV oficial: ${lotteryType} (${period})`);
        sourceBytes=CsvLoader.readSourceBytes(lotteryType);
        dataset = CsvLoader.loadFromBytes(lotteryType, period, sourceBytes);
        console.log(lotteryType === 'duplasena'
          ? `   CSV filtrado: ${dataset.totalDraws / 2} concursos completos (${dataset.totalDraws} resultados de sorteio)`
          : `   CSV filtrado: ${dataset.totalDraws} concursos`);
        console.log(`   Extras alinhados: ${dataset.dadosExtras.length} registros`);
      } catch (error: any) {
        console.error('❌ Erro ao carregar CSV:', error);
        return {
          success: false,
          errorCode: error instanceof OperationalStorageError ? 'OPERATIONAL_STORAGE_UNAVAILABLE' : 'CSV_DATA_INVALID',
          error: `Erro ao carregar dados da loteria ${lotteryType}: ${error.message}`
        };
      }

      if (dataset.periodContext?.eligibility === 'insufficient-history') {
        const availability = {
          status: 'insufficient-history' as const,
          lotteryType,
          period,
          requestedStartDate: dataset.periodContext.startDate
            ? PeriodContext.formatDate(dataset.periodContext.startDate)
            : null,
          historyFirstDate: dataset.periodContext.historyFirstDate,
          historyLastDate: dataset.periodContext.historyLastDate,
          minimumAvailableDate: dataset.periodContext.minimumAvailableDate
        };
        return {
          success: false,
          errorCode: 'PERIOD_UNAVAILABLE',
          periodAvailability: availability,
          error: `Período ${period} indisponível para ${lotteryType}. O histórico começa em ${availability.historyFirstDate ?? 'data não identificada'}; a janela integral exige início em ${availability.requestedStartDate ?? 'data não identificada'}. Disponibilidade prevista a partir de ${availability.minimumAvailableDate ?? 'data a determinar'}.` 
        };
      }
      if (dataset.periodContext?.eligibility === 'insufficient-data') {
        return {
          success: false,
          errorCode: 'PERIOD_INSUFFICIENT_DATA',
          periodAvailability: {
            status: 'insufficient-data', lotteryType, period,
            requestedStartDate: dataset.periodContext.startDate ? PeriodContext.formatDate(dataset.periodContext.startDate) : null,
            historyFirstDate: dataset.periodContext.historyFirstDate,
            historyLastDate: dataset.periodContext.historyLastDate,
            minimumAvailableDate: dataset.periodContext.minimumAvailableDate
          },
          error: `Não há dados suficientes para o período ${period} de ${lotteryType}.`
        };
      }
      if (dataset.totalDraws === 0) {
        return {
          success: false,
          errorCode: 'PERIOD_INSUFFICIENT_DATA',
          error: `Nenhum dado disponível para ${lotteryType} no período ${period}.`
        };
      }

      // ============================================
      // CONFIGURAR ENGINE
      // ============================================
      const numerosPorJogo = extraNumbers || config.numerosPadrao;

      const seed = params.seed === undefined ? randomBytes(4).readUInt32BE(0) : params.seed;
      if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) {
        throw new Error('[IAOrchestrator] Seed deve ser inteiro entre 0 e 2^32-1.');
      }

      const engineConfig = withEnginePeriod({
        ...config,
        seed,
        numerosPadrao: numerosPorJogo,
        temTime: config.temTime || false,
        temTrevos: config.temTrevos || false,
        temMes: config.temMes || false,
        isSuperSete: config.isSuperSete || false,
        isLoteca: config.isLoteca || false
      }, period);

      let totalAnalyzedContests = dataset.totalDraws;
      const extras: import('./engines/BaseEngine').EngineExtras = {
        dadosTimes: config.temTime ? dataset.dadosExtras : undefined,
        dadosMeses: config.temMes ? dataset.dadosExtras : undefined,
        dadosTrevos: config.temTrevos ? dataset.dadosExtras : undefined
      };
      if (lotteryType === 'duplasena') {
        if (dataset.dados.length % 2 !== 0 || dataset.concursos.length !== dataset.dados.length || dataset.datas.length !== dataset.dados.length) {
          throw new Error('[IAOrchestrator] Dataset Dupla Sena desalinhado: cada concurso deve conter exatamente dois sorteios.');
        }
        const grouped: NonNullable<import('./engines/BaseEngine').EngineExtras['duplaSenaContests']> = [];
        for (let index = 0; index < dataset.dados.length; index += 2) {
          const contest = dataset.concursos[index];
          const date = dataset.datas[index];
          if (dataset.concursos[index + 1] !== contest || dataset.datas[index + 1] !== date) {
            throw new Error(`[IAOrchestrator] Dupla Sena concurso ${contest} sem par de sorteios alinhado no CSV filtrado.`);
          }
          const first = dataset.dados[index];
          const second = dataset.dados[index + 1];
          if (first.length !== 6 || second.length !== 6 || new Set(first).size !== 6 || new Set(second).size !== 6) {
            throw new Error(`[IAOrchestrator] Dupla Sena concurso ${contest} possui sorteio incompleto ou inválido.`);
          }
          grouped.push({ contest, date, first: [...first], second: [...second] });
        }
        if (grouped.length !== dataset.totalDraws / 2) {
          throw new Error('[IAOrchestrator] Quantidade de concursos agrupados diverge do CSV da Dupla Sena.');
        }
        extras.duplaSenaContests = grouped;
        totalAnalyzedContests = grouped.length;
        console.log(`   Dupla Sena agrupada: ${grouped.length} concursos; ${grouped.length * 2} sorteios pareados.`);
      }

      // ============================================
      // CRIAR E EXECUTAR ENGINE
      // ============================================
      const datasetHash = fingerprintDataset({
        lottery: lotteryType,
        period,
        contests: dataset.concursos,
        dates: dataset.datas,
        draws: dataset.dados,
        extras: dataset.dadosExtras
      });
      // CsvLoader já validou cada data via PeriodContext.parseDate e calculou
      // os limites cronológicos normalizados em ISO, independentemente do formato
      // original (por exemplo, DD/MM/AAAA no CSV da Super Sete).
      const datasetFirstDate = dataset.periodContext?.firstDate ?? null;
      const datasetLastDate = dataset.periodContext?.lastDate ?? null;
      if (!datasetFirstDate || !datasetLastDate) {
        throw new Error(`[IAOrchestrator] Proveniência temporal ausente para ${lotteryType}/${period}; o CSV foi carregado sem limites cronológicos válidos.`);
      }
      const generation = withGenerationProvenance({
        lottery: lotteryType,
        period,
        engine: method.trim().toLowerCase(),
        seed,
        datasetHash,
        datasetRows: dataset.totalDraws,
        datasetFirstDate,
        datasetLastDate,
        runtimeAlgorithmVersion: 'cp31-prod01-v1',
        requestedGames: count
      }, () => withEmpiricalReference({lottery:lotteryType,period,engine:method.trim().toLowerCase(),contests:totalAnalyzedContests,firstDate:datasetFirstDate,lastDate:datasetLastDate,sourceSha256:dataset.sourceSha256,datasetSha256:datasetHash}, () => {
        const engine = EngineFactory.criarEngine(method, dataset.dados, engineConfig, isPro, extras);
        return engine.gerarJogos(count, seed, {
          dispersao,
          period,
          filters,
          extraNumbers: numerosPorJogo
        });
      }, sourceBytes));
      // CP-26: persistir o envelope antes de devolver uma geração bem-sucedida.
      // Falha no ledger bloqueia a resposta de sucesso (fail-closed).
      try {persistGenerationProvenance(generation.provenance);}
      catch (error) {
        console.error('[GenerationLedger] Falha operacional:',error);
        return {success:false,lotteryType,errorCode:'GENERATION_LEDGER_FAILURE',error:'Não foi possível persistir a proveniência; geração não entregue.'};
      }
      const result = generation.value;
      const gamesWithProvenance = result.games.map((game, index) => ({
        ...game,
        generationProvenance: { generationId: generation.provenance.generationId, gameIndex: index + 1, gameSha256: fingerprintDataset(game) }
      }));

      // ============================================
      // PROPAGAR ESTADO DE EVIDÊNCIA DA ENGINE
      // ============================================
      return {
        success: true,
        method,
        lotteryType,
        count,
        games: gamesWithProvenance,
        analysis: {
          totalDraws: totalAnalyzedContests,
          period,
          dispersao
        },
        confidence: null,
        predictionEvidence: result.predictionEvidence,
        engineName: result.engineName,
        explanation: result.explanation || [
          `🧠 IA ${method} aplicada`,
          `📊 ${totalAnalyzedContests} concursos analisados`,
          'Desempenho preditivo ainda não medido fora da amostra.'
        ],
        iaUsed: totalAnalyzedContests >= 10,
        totalHistorico: totalAnalyzedContests,
        generationProvenance: generation.provenance,
        timestamp: new Date().toISOString()
      };

    } catch (error: any) {
      console.error('❌ Erro no generate:', error);
      return {
        success: false,
        ...(error instanceof EmpiricalReferenceError ? {errorCode: 'EMPIRICAL_REFERENCE_INVALID' as const} : isWeightFailure(error) ? {errorCode: 'RUNTIME_WEIGHT_FAILURE' as const} : {errorCode: error instanceof OperationalStorageError ? 'OPERATIONAL_STORAGE_UNAVAILABLE' as const : 'GENERATION_INTERNAL_FAILURE' as const}),
        error: error.message || 'Erro ao gerar jogos'
      };
    }
  }

  // ============================================
  // MÉTODO: ANALISAR DADOS
  // ============================================

  /**
   * Analisa dados históricos
   * 
   * A análise retorna métricas estruturais dos dados, sem estimar chance de acerto.
   */
  async analyze(params: AnalyzeParams): Promise<any> {
    try {
      const { lotteryType, history } = params;
      const config = LOTTERY_CONFIGS[lotteryType];
      
      if (!config) {
        return { 
          success: false, 
          error: `Loteria ${lotteryType} não encontrada` 
        };
      }

      const dados = history || [];

      if (dados.length < 10) {
        return {
          success: false,
          error: 'Dados insuficientes para análise (mínimo 10 concursos)'
        };
      }

      const frequency = new FrequencyAnalyzer(dados);
      const delay = new DelayAnalyzer(dados);
      const dispersion = new DispersionAnalyzer(dados);
      const patterns = new PatternAnalyzer(dados);
      const probability = new ProbabilityAnalyzer(dados);
      const dataQuality = this.dataQualityAnalyzer.analyze(dados, {
        expectedNumbersPerDraw: config.numerosPadrao,
        minNumber: config.incluirZero ? 0 : 1,
        maxNumber: config.maxNumero,
        allowDuplicates: lotteryType === 'supersete' || lotteryType === 'loteca',
      });

      return {
        success: true,
        lotteryType,
        analysis: {
          frequency: frequency.getRanking(20),
          delay: delay.getRanking(20),
          dispersion: {
            recentNumbers: Array.from(dispersion.getRecentes()),
            windowSize: 15
          },
          patterns: patterns.getMelhoresPadroes(10),
          probability: {
            entropia: probability.getEntropia(),
            variancia: probability.getVariancia()
          },
          dataQuality
        },
        totalDraws: dados.length,
        timestamp: new Date().toISOString()
      };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || 'Erro ao analisar dados'
      };
    }
  }

  // ============================================
  // MÉTODO: PREDIZER
  // ============================================

  /**
   * Faz predições baseadas em dados históricos
   * Usa a engine preditiva (PRO)
   */
  async predict(params: PredictParams): Promise<any> {
    try {
      const { lotteryType, history, count } = params;
      const config = LOTTERY_CONFIGS[lotteryType];
      const period = normalizePeriod(params.period ?? 'all');
      
      if (!config) {
        return { 
          success: false, 
          error: `Loteria ${lotteryType} não encontrada` 
        };
      }

      const dados = history || [];

      if (dados.length < 10) {
        return {
          success: false,
          error: 'Dados insuficientes para predição (mínimo 10 concursos)'
        };
      }

      const engineConfig = withEnginePeriod({
        ...config,
        numerosPadrao: config.numerosPadrao,
        lotteryType: config.lotteryType
      }, period);

      const engine = EngineFactory.criarEngine('predictive', dados, engineConfig, true);
      const result = engine.gerarJogos(count, Date.now(), { dispersao: 15 });

      return {
        success: true,
        lotteryType,
        predictions: result.games.map((g: any) => g.numeros),
        confidence: null,
        predictionEvidence: result.predictionEvidence,
        explanation: result.explanation,
        timestamp: new Date().toISOString()
      };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || 'Erro ao fazer predição'
      };
    }
  }

  // ============================================
  // MÉTODOS: LISTAGEM E CONSULTA
  // ============================================

  /**
   * Lista todas as engines disponíveis
   */
  listarEngines(isPro: boolean = false): any[] {
    return EngineFactory.listarEngines(isPro);
  }

  /**
   * Verifica se uma engine está disponível
   */
  isEngineDisponivel(method: string, isPro: boolean = false): boolean {
    return EngineFactory.isEngineDisponivel(method, isPro);
  }

  /**
   * Obtém informações de uma engine
   */
  getEngineInfo(method: string, isPro: boolean = false): any {
    return EngineFactory.getEngineInfo(method, isPro);
  }

  /**
   * Lista todas as loterias suportadas
   */
  listarLoterias(): string[] {
    return Object.keys(LOTTERY_CONFIGS);
  }

  /**
   * Obtém configuração de uma loteria
   */
  getLoteriaConfig(lotteryType: string): any {
    return LOTTERY_CONFIGS[lotteryType] || null;
  }
}

// ============================================
// SEÇÃO 5: EXPORTS
// ============================================

export const orchestrator = new IAOrchestrator();
export { LotecaColumnAnalytics } from './services/LotecaColumnAnalytics';
export { MegaSenaProfileMatrixAudit } from './services/MegaSenaProfileMatrixAudit';
export { analyzeDuplaSena } from './services/DuplaSenaAnalytics';
export { IAOrchestrator };
export default orchestrator;

export { splitDuplaSenaDrawDatasets } from './services/DuplaSenaIndependentDataset';
export { buildDuplaSenaJointProposal } from './services/DuplaSenaJointSelection';
export { createDuplaSenaIndependentTrainingPlan, buildDuplaSenaPeriodJobs, DUPLA_SENA_ENGINE_IDS } from './services/DuplaSenaIndependentTrainingPlan';

export { createDuplaSenaTrainingAdapterRegistry, DuplaSenaTrainingAdapterOptions } from './services/DuplaSenaTrainingAdapterRegistry';
export { flattenEngineWeights, restoreEngineWeights } from './services/DuplaSenaWeightCodec';
export { prepareDuplaSenaCampaigns, DuplaSenaCampaignPreparation } from './services/DuplaSenaCampaignFactory';

export { executeDuplaSenaCampaigns, DuplaSenaCampaignExecutionArtifact, DuplaSenaCampaignExecutionResult } from './services/DuplaSenaCampaignExecutor';

export { LotteryEnginePeriodMatrixAudit } from './services/LotteryEnginePeriodMatrixAudit';
export type { LotteryEnginePeriodMatrixAuditOptions, LotteryEnginePeriodMatrixAuditReport } from './services/LotteryEnginePeriodMatrixAudit';

// CP-19D-B — composição offline dos nove motores, sem ativar runtime ou publicação.
export {
  createNineEngineOfflineTrainingAdapterRegistry
} from './services/NineEngineOfflineTrainingAdapterRegistry';
export type {
  NineEngineOfflineTrainingAdapterRegistryOptions,
  NineEngineAdaptiveOptions
} from './services/NineEngineOfflineTrainingAdapterRegistry';
