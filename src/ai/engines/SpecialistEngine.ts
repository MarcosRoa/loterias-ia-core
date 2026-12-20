/** CP31-PROD-02 | Sem encaminhamento mensal no fluxo operacional. */
/** CP31-PROD-01 | Seleção final Super Sete por coluna, código estrutural com distância mínima 2 e orçamento real. */
/** CP30.9A | 11/12/2026 | CAMINHO: src/ai/engines/SpecialistEngine.ts | MOTIVO: Corrigir a seleção de jogos posicionais do Specialist, evitando combinações repetidas e preservando os pools independentes C1–C7. */
/** CP-29C-C | 11/12/2026
 * CAMINHO: src/ai/engines/SpecialistEngine.ts
 * MOTIVO: Impedir que a Loteca entre na geração de jogos, preservando seu treinamento diagnóstico especializado.
 * RESPONSABILIDADE: Aplicar o bloqueio compartilhado antes de qualquer seleção, scorer ou fallback.
 */
/**
 * ATUALIZAÇÃO CP14 — 22/11/2026
 * CAMINHO: src/ai/engines/SpecialistEngine.ts
 * MOTIVO: Integrar geração especializada da Dupla Sena sem achatar os dois sorteios no scorer numérico comum.
 * RESPONSABILIDADE: Encaminhar a modalidade à estratégia específica do motor e preservar os fluxos das demais loterias.
 */
// CAMINHO: src/ai/engines/SpecialistEngine.ts
// DATA: 19/11/2026
// MOTIVO: Corrigir a seleção especialista para usar o pool real de candidatos e seu tamanho efetivo.
// RESPONSABILIDADE: Normalizar e selecionar somente os candidatos retornados pelo CandidatePool.
// INTEGRAÇÕES: CandidatePool; ScoreNormalizer; WeightedSelectionStrategy.
// CONTRATOS: poolSize deve ser igual ao número de candidatos efetivamente entregue à estratégia.
// RESTRIÇÕES: Não altera pesos, critérios de ranking ou tamanho configurado do pool.
// ============================================================
// CP-13 — INTEGRAÇÃO DO DOMÍNIO LOTOMANIA NO SPECIALIST
// CAMINHO: src/ai/engines/SpecialistEngine.ts
// DATA: 18/11/2026
// MOTIVO: Alinhar o avaliador de produção ao domínio 0..99 da Lotomania.
// RESPONSABILIDADE: Instanciar GameEvaluator com o menor número permitido pela configuração da modalidade.
// INTEGRAÇÕES: BaseEngine.EngineConfig; GameEvaluator.
// CONTRATOS: incluirZero determina minNumero=0; demais modalidades permanecem minNumero=1.
// DEPENDÊNCIAS FUTURAS: Regressão de geração do Specialist em todas as modalidades suportadas.
// RESTRIÇÕES: Não altera pesos, heurísticas nem configurações de produção.
// ============================================================
// ============================================
// CAMINHO: src/ai/engines/SpecialistEngine.ts
// DATA: 11/11/2026
// MOTIVO: Corrigir o contexto de período e motor no ramo posicional do Super Sete.
// PACOTE: 017 — Roteamento de conhecimento por período.
// ============================================
// ============================================
// CAMINHO: src/ai/engines/SpecialistEngine.ts
// DATA: 11/11/2026
// MOTIVO: Remover métricas que não representam desempenho preditivo observado e padronizar a evidência entregue pelo motor.
// ============================================
// IMPLEMENTA:
// - Remove percentuais de confiança não medidos.
// - Declara desempenho preditivo como não avaliado até existir relatório Walk-Forward validado.
// ============================================
// ============================================
// CAMINHO: src/ai/engines/SpecialistEngine.ts
// DATA DE CRIAÇÃO/ATUALIZAÇÃO: 2026-10-25
// STATUS: INTEGRAÇÃO ADAPTATIVA
// VERSÃO: 2.2.0 (INTEGRAÇÃO ADAPTATIVA)
// ============================================ 
// 
// SEÇÃO 1: IMPORTS
// SEÇÃO 2: SPECIALIST ENGINE
// SEÇÃO 3: MÉTODO GERAR JOGOS
// SEÇÃO 4: CÁLCULO DE SCORES
// SEÇÃO 5: EXPORTS
// ============================================

// ============================================
// SEÇÃO 1: IMPORTS
// ============================================

import { createNotEvaluatedPredictionEvidence } from '../evaluation/PredictionEvidence';
import {
    BaseEngine,
    EngineConfig,
    EngineExtras,
    EngineResult,
    JogoGerado
} from './BaseEngine';

import { FrequencyAnalyzer } from '../analysis/FrequencyAnalyzer';
import { DelayAnalyzer } from '../analysis/DelayAnalyzer';
import { DispersionAnalyzer } from '../analysis/DispersionAnalyzer';
import { PatternAnalyzer } from '../analysis/PatternAnalyzer';
import { GameEvaluator } from '../evaluation/GameEvaluator';
import { ScoreItem } from '../types';
import {
    EngineLearningBridge,
    SpecialistLearningContext,
    SuperSeteLearningContext
} from '../services/EngineLearningBridge';
import { validateEngineWeights } from '../services/PeriodEngineWeightAdapter';

export interface SpecialistPositionalProfile {
    candidateMultiplier: number;
    maxSelectionAttempts: number;
}

/**
 * Amostra e ranqueia cada posição isoladamente. A função deliberadamente não
 * recebe jogos completos, avaliador global ou perfis de outras posições.
 */
export function selectIndependentSpecialistColumns(
    scoresByPosition: Array<Array<{ numero: number; score: number }>>,
    profiles: SpecialistPositionalProfile[],
    quantity: number,
    seed: number,
    random: (seed: number) => number
): Array<Array<{ numero: number; score: number }>> {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100 || scoresByPosition.length !== 7 || profiles.length !== 7) {
        throw new Error('[SpecialistEngine] São obrigatórios sete contextos posicionais e quantidade entre 1 e 100.');
    }
    // A estrutura não consulta qualquer score ou perfil. Um código de 3 símbolos
    // com quatro redundâncias módulo 10 garante distância de Hamming >= 2:
    // uma alteração isolada em a,b,c altera pelo menos uma redundância.
    // Permutações injetivas individuais mantêm essa distância, sem rejeição
    // global, redraw dependente de outras colunas ou ordenação global de jogos.
    const codebook=Array.from({length:1000},(_,i)=>{
        const a=i%10,b=Math.floor(i/10)%10,c=Math.floor(i/100);
        return {symbols:[a,b,c,(a+b)%10,(b+c)%10,(a+c)%10,(a+b+c)%10],rank:random((seed+Math.imul(i+1,0x9e3779b1))>>>0),i};
    }).sort((a,b)=>a.rank-b.rank||a.i-b.i).slice(0,quantity);
    return scoresByPosition.map((scores, position) => {
        const profile = profiles[position];
        if (!profile || !Number.isInteger(profile.candidateMultiplier) || profile.candidateMultiplier < 1 || profile.candidateMultiplier > 20 ||
            !Number.isInteger(profile.maxSelectionAttempts) || profile.maxSelectionAttempts < 1 || profile.maxSelectionAttempts > 5000 ||
            !Array.isArray(scores) || scores.length !== 10 || new Set(scores.map(item=>item.numero)).size!==10 || scores.some(item =>
                !item || !Number.isInteger(item.numero) || item.numero < 0 || item.numero > 9 ||
                !Number.isFinite(item.score) || item.score < 0)) {
            throw new Error(`[SpecialistEngine] Perfil ou scores inválidos na coluna ${position + 1}.`);
        }
        const symbols=codebook.map(row=>row.symbols[position]);
        const frequencies=new Map<number,number>();for(const symbol of symbols)frequencies.set(symbol,(frequencies.get(symbol)??0)+1);
        const distinct=[...frequencies.keys()].sort((a,b)=>frequencies.get(b)!-frequencies.get(a)!);
        const total = distinct.length * profile.candidateMultiplier;
        if (total > profile.maxSelectionAttempts) {
            throw new Error(`[SpecialistEngine] Orçamento de tentativas insuficiente na coluna ${position + 1}: ${profile.maxSelectionAttempts} para ${total} candidatos.`);
        }
        const available=scores.map(x=>({...x})).sort((a,b)=>a.numero-b.numero);
        const assigned=new Map<number,{numero:number;score:number}>();
        for(let index=0;index<distinct.length;index++){
            const sum=available.reduce((a,b)=>a+b.score,0);
            if(!Number.isFinite(sum)||sum<=0)throw new Error(`[SpecialistEngine] Suporte positivo insuficiente na coluna ${position+1}.`);
            let best: {numero:number;score:number}|undefined;
            for(let attempt=0;attempt<profile.candidateMultiplier;attempt++){
                const streamSeed=(seed+Math.imul(position+1,0x85ebca6b)+Math.imul(index+1,0xc2b2ae35)+Math.imul(attempt+1,0x27d4eb2f))>>>0;
                const u=random(streamSeed);if(!Number.isFinite(u)||u<0||u>=1)throw Error('[SpecialistEngine] Fluxo aleatório inválido.');
                let remaining=u*sum;let candidate=available.filter(x=>x.score>0).slice(-1)[0];
                for(const item of available){remaining-=item.score;if(remaining<0){candidate=item;break;}}
                if(!best||candidate.score>best.score||(candidate.score===best.score&&candidate.numero<best.numero))best=candidate;
            }
            assigned.set(distinct[index],best!);
            available.splice(available.findIndex(x=>x.numero===best!.numero),1);
        }
        return symbols.map(symbol=>({...assigned.get(symbol)!}));
    });
}

// ============================================
// SEÇÃO 2: SPECIALIST ENGINE
// ============================================

/**
 * Motor de IA Especialista
 * 
 * Responsabilidade:
 * - Avaliar e selecionar os melhores jogos
 * - Gerar múltiplos candidatos independentes
 * - Deixar o GameEvaluator decidir os melhores
 * - Aplicar diversificação APENAS no resultado final
 * 
 * Fluxo:
 * 1. Obtém dados de múltiplos analisadores
 * 2. Calcula scores para todos os números (determinístico)
 * 3. Gera múltiplos candidatos INDEPENDENTES (sem diversificação)
 * 4. Avalia cada candidato com GameEvaluator
 * 5. Seleciona os melhores por score
 * 6. Aplica diversificação APENAS nos selecionados
 * 7. Retorna jogos com explicações
 * 
 * Características:
 * - Gera mais candidatos para selecionar os melhores
 * - Candidatos são independentes entre si
 * - Diversificação só no resultado final
 * - Usa GameEvaluator para avaliar qualidade
 * 
 * @throws Error se dados forem insuficientes ou dependências não inicializadas
 * 
 * @example
 * ```typescript
 * const engine = new SpecialistEngine(dados, config, isPro, extras);
 * const result = engine.gerarJogos(5, 12345, { 
 *   dispersao: 15,
 *   multiplicadorCandidatos: 5 
 * });
 * ```
 */
export class SpecialistEngine extends BaseEngine {
/**
     * Avaliador de jogos
     */
    private evaluator: GameEvaluator;

    /**
     * Fator multiplicador de candidatos (gera N vezes mais)
     */
    private candidatoMultiplier: number = 5;

    /**
     * Pesos para o cálculo do score
     * 
     * A Specialist Engine combina:
     * - Frequência: 40%
     * - Atraso: 30%
     * - Padrão: 30%
     * 
     * Nota: A dispersão NÃO faz parte da soma ponderada.
     * Ela é aplicada como uma penalidade posterior ao score,
     * ajustando números que apareceram recentemente.
     */
    private weights = {
        frequencia: 0.40,
        atraso: 0.30,
        padrao: 0.30
    };

    /**
     * Fator de penalidade da dispersão
     */
    private dispersionPenaltyFactor: number = 1.0;

    /**
     * Quantos números gerar por padrão
     */
    private numbersPerPattern: number = 3;

    /**
     * Conhecimento adaptativo fornecido pelo cérebro central.
     * A lógica especialista continua sendo aplicada nesta engine;
     * o aprendizado apenas recalibra seus pesos nativos.
     */
    private specialistLearning!: SpecialistLearningContext;

    private superSeteLearning!: SuperSeteLearningContext;

    constructor(
        dados: number[][],
        config: EngineConfig,
        isPro: boolean = false,
        extras?: EngineExtras
    ) {
        super(dados, config, isPro, extras);
        this.evaluator = new GameEvaluator(config.maxNumero, config.numerosPadrao, config.incluirZero ? 0 : 1);
        
        // Validação inicial
        this.validarDependencias();
    }

    // ============================================
    // SEÇÃO 3: MÉTODO GERAR JOGOS
    // ============================================

    getNome(): string {
        return '🎯 IA Especialista';
    }

    getDescricao(): string {
        return 'Avalia e seleciona os melhores jogos';
    }

    gerarJogos(quantidade: number, seed: number, params: any = {}): EngineResult {
        this.assertGenerationEnabled();
        // ============================================
        // VALIDAÇÕES EXPLÍCITAS - SEM FALLBACK
        // ============================================
        const duplaSenaResult = this.gerarJogosDuplaSenaEspecializado(quantidade, seed, 'specialist');
        if (duplaSenaResult) return duplaSenaResult;

        this.validarContexto();
        this.validarQuantidade(quantidade);
        this.validarDadosSuficientes();

        // ============================================
        // CÉREBRO ADAPTATIVO CENTRAL
        // ============================================
        const learningBridge = new EngineLearningBridge();

        if (!(this.config.isSuperSete || this.config.lotteryType === 'supersete')) {
            this.specialistLearning =
                learningBridge.prepararEspecialista(
                    this.dados,
                    {
                        loteria: this.config.lotteryType,
                    period: this.config.period,
                    engine: 'specialist',
                        maxNumero: this.config.maxNumero,
                        incluirZero: this.config.incluirZero,
                        quantidadeNumeros: this.config.numerosPadrao,
                        minTreino: 300,
                        passo: 1,
                        recentWindow: 20
                    }
                );
        }
        // ============================================
        // SUPER SETE — FLUXO POSICIONAL EXCLUSIVO
        // ============================================
        if (
            this.config.isSuperSete ||
            this.config.lotteryType === 'supersete'
        ) {
            this.superSeteLearning =
                learningBridge.prepararSuperSete(
                    this.dados,
                    {
                        loteria: this.config.lotteryType,
                        period: this.config.period,
                        engine: 'specialist',
                        maxNumero: this.config.maxNumero,
                        incluirZero: this.config.incluirZero,
                        quantidadeNumeros: 7,
                        minTreino: 300,
                        passo: 1,
                        topPatternsCount: 10,
                        numbersPerPattern: 5,
                        recentWindow: 20
                    }
                );

            const perfis = this.superSeteLearning.engineParametersByPosition;
            const columns=selectIndependentSpecialistColumns(this.superSeteLearning.scoresPorPosicao,perfis,quantidade,seed,s=>this.random.next(s));
            const candidateBudget=columns.reduce((sum,column,position)=>sum+new Set(column.map(x=>x.numero)).size*perfis[position].candidateMultiplier,0);
            const jogosSuperSete: JogoGerado[] = [];
            for (let i = 0; i < quantidade; i++) {
                const numeros = columns.map(column=>column[i].numero);
                const scoreColunas = this.superSeteLearning.scoresPorPosicao.reduce((sum, scores, position) => {
                    const selected = scores.find(item => item.numero === numeros[position]);
                    if (!selected) throw new Error(`[SpecialistEngine] Score ausente para C${position + 1}, dígito ${numeros[position]}.`);
                    return sum + selected.score;
                }, 0) / 7;
                const jogo = this.criarJogo(numeros, seed + i, [
                    '🎯 Amostragem ponderada independente em C1–C7',
                    '🧠 Pesos e scores posicionais próprios',
                    '🛡️ Duplicidade exata e semelhança excessiva bloqueadas',
                    `📊 Média dos scores posicionais: ${scoreColunas.toFixed(2)}`
                ]);
                jogo.colunas = numeros.map(numero => [numero]);
                jogosSuperSete.push(jogo);
            }

            return {
                games: jogosSuperSete,
                confidence: null,
                predictionEvidence: createNotEvaluatedPredictionEvidence(),
                engineName: this.getNome(),
                explanation: [
                'Desempenho preditivo ainda não medido fora da amostra.',
                    `🎯 ${this.dados.length} concursos analisados`,
                    `📊 Candidatos posicionais efetivamente avaliados: ${candidateBudget} candidatos`,
                    '🧠 Scores posicionais com pesos operacionais',
                    '📈 Super Sete: 7 posições × 10 dígitos',
                ]
            };
        }

        // ============================================
        // PARÂMETROS
        // ============================================
        const dispersao = params.dispersao || 15;
        if (params.multiplicadorCandidatos !== undefined) {
            this.candidatoMultiplier = params.multiplicadorCandidatos;
        }
        if (params.numbersPerPattern !== undefined) {
            this.numbersPerPattern = params.numbersPerPattern;
        }
        if (params.dispersionPenaltyFactor !== undefined) {
            this.dispersionPenaltyFactor = params.dispersionPenaltyFactor;
        }

        // ============================================
        // OBTÉM ANALISADORES COM VALIDAÇÃO
        // ============================================
        const frequency = this.obterFrequency();
        const delay = this.obterDelay();
        const dispersion = this.obterDispersion(dispersao);
        const patterns = this.obterPatterns();

        // ============================================
        // CALCULA SCORES (DETERMINÍSTICO - SEM SEED)
        // ============================================
        const scores = this.aplicarPesosNumericosTimemania(this.calcularScores(
            frequency,
            delay,
            dispersion,
            patterns,
            this.obterPesosAdaptativos()
        ));

        // ============================================
        // GERA CANDIDATOS INDEPENDENTES
        // ⚠️ SEM DIVERSIFICAÇÃO - cada candidato é independente
        // ============================================
        // O multiplicador posicional pertence exclusivamente ao ramo Super Sete.
        // No fluxo numérico genérico, use o parâmetro próprio desta engine.
        const totalCandidatos = quantidade * this.candidatoMultiplier;
        const seeds = this.gerarSeeds(totalCandidatos, seed);
        
        const candidatos: { numeros: number[]; score: number }[] = [];

        // NÃO PASSAMOS jogosGerados para selecionarNumeros
        // Cada candidato é gerado de forma independente
        for (let i = 0; i < totalCandidatos; i++) {
            // Seleciona números SEM diversificação
            const numeros = this.selecionarNumerosSemDiversificacao(
                scores,
                this.config.numerosPadrao,
                seeds[i]
            );

            // Avalia o jogo
            const avaliacao = this.evaluator.avaliarJogo(numeros);
            
            candidatos.push({
                numeros,
                score: avaliacao.score || 0
            });
        }

        // ============================================
        // SELECIONA OS MELHORES CANDIDATOS
        // ============================================
        candidatos.sort((a, b) => b.score - a.score);
        const selecionados = candidatos.slice(0, quantidade);

        // ============================================
        // APLICA DIVERSIFICAÇÃO APENAS NOS SELECIONADOS
        // ============================================
        const jogos: JogoGerado[] = [];
        const numerosSelecionados: number[][] = [];

        for (let i = 0; i < selecionados.length; i++) {
            const item = selecionados[i];
            
            // Aplica diversificação apenas nos selecionados
            const numerosDiversificados = this.diversificationService.diversificar(
                numerosSelecionados,
                item.numeros,
                seed + i * 1000,
                scores
            );

            const jogo = this.criarJogo(numerosDiversificados, seed + i, [
                '🎯 Selecionado entre múltiplos candidatos',
                `📊 Score: ${item.score.toFixed(0)}%`
            ]);
            
            jogos.push(jogo);
            numerosSelecionados.push(numerosDiversificados);
        }

        // ============================================
        // ============================================

        return {
            games: jogos,
            confidence: null,
            predictionEvidence: createNotEvaluatedPredictionEvidence(),
            engineName: this.getNome(),
            explanation: [
                'Desempenho preditivo ainda não medido fora da amostra.',
                `🎯 ${this.dados.length} concursos analisados`,
                '📊 Pool de candidatos avaliado com seleção ponderada',
                `🧠 Pesos adaptativos: ${this.obterResumoPesosAdaptativos()}`,
            ]
        };
    }

    // ============================================
    // SEÇÃO 4: CÁLCULO DE SCORES
    // ============================================

    /**
     * Calcula scores para todos os números
     * 
     * ⚠️ Este método é DETERMINÍSTICO.
     * A mesma entrada produz a mesma saída.
     * A aleatoriedade é introduzida apenas na seleção.
     * 
     * @param frequency - Analisador de frequência
     * @param delay - Analisador de atraso
     * @param dispersion - Analisador de dispersão
     * @param patterns - Analisador de padrões
     * @returns Lista de scores
     */
    private calcularScores(
        frequency: FrequencyAnalyzer,
        delay: DelayAnalyzer,
        dispersion: DispersionAnalyzer,
        patterns: PatternAnalyzer,
        pesos: {
            frequencia: number;
            atraso: number;
            padrao: number;
        }
    ): ScoreItem[] {
        const min = this.config.incluirZero ? 0 : 1;
        const max = this.config.maxNumero;
        const scores: ScoreItem[] = [];

        // ============================================
        // OBTÉM NÚMEROS DOS MELHORES PADRÕES
        // ============================================
        const melhoresPadroes = patterns.getMelhoresPadroes(3);
        const padroesNumeros = new Set<number>();
        
        for (const padrao of melhoresPadroes) {
            const nums = patterns.gerarNumerosPorPadrao(
                padrao,
                this.numbersPerPattern,
                max
            );
            for (const n of nums) {
                padroesNumeros.add(n);
            }
        }

        // ============================================
        // CALCULA SCORE PARA CADA NÚMERO
        // ============================================
        for (let i = min; i <= max; i++) {
            // Obtém valores normalizados (0-1)
            const freqScore = frequency.getFrequenciaNormalizada(i) / 100;
            const delayScore = delay.getAtrasoNormalizado(i) / 100;
            const padraoScore = padroesNumeros.has(i) ? 0.9 : 0.1;

            // Aplica os pesos efetivos:
            // os pesos nativos da Especialista preservam sua identidade,
            // enquanto o cérebro adaptativo recalibra a importância de
            // frequência, atraso e padrões.
            let score = (
                freqScore * pesos.frequencia +
                delayScore * pesos.atraso +
                padraoScore * pesos.padrao
            );

            // ============================================
            // APLICA PENALIDADE DE DISPERSÃO
            // A dispersão NÃO faz parte da soma ponderada.
            // Ela é um modificador que penaliza números que
            // apareceram recentemente.
            // ============================================
            score = dispersion.aplicarPenalidade(
                i,
                score
            );

            scores.push({
                numero: i,
                score: Math.max(0, Math.min(1, score)) // Garante [0, 1]
            });
        }

        return scores;
    }

    /**
     * Converte os pesos aprendidos pelo cérebro central em pesos
     * compatíveis com a identidade da Especialista.
     *
     * Frequência:
     * - frequencia
     *
     * Atraso:
     * - atraso
     * - atrasoRelativo
     * - regularidadeAtraso
     *
     * Padrão:
     * - suportePadrao
     *
     * Os pesos nativos 40/30/30 continuam sendo a estrutura do motor;
     * o aprendizado atua como recalibração multiplicativa e o resultado
     * é renormalizado para manter soma 1.
     */
    private obterPesosAdaptativos(): {
        frequencia: number;
        atraso: number;
        padrao: number;
    } {
        if (!this.specialistLearning) {
            throw new Error(
                '[SpecialistEngine] Conhecimento adaptativo não foi preparado antes do cálculo de scores.'
            );
        }

        const aprendidos =
            this.specialistLearning.conhecimento.pesosAdaptativos;
        const pesosNativos = this.specialistLearning.conhecimento.pesosNativosMotor;
        if (!pesosNativos) throw new Error('[SpecialistEngine] Pesos nativos ausentes para o contexto resolvido.');
        // Lotomania's existing global catalog stores only its 12-factor adaptive vector for these engines.
        // Keep its established native baseline; Quina uses the explicit 3-factor native schema below.
        const legacyLotomaniaScoringOnly = this.config.lotteryType.trim().toLowerCase() === 'lotomania' &&
            Object.keys(pesosNativos).sort().join('|') === Object.keys(aprendidos).sort().join('|');
        if (!legacyLotomaniaScoringOnly) {
            validateEngineWeights('specialist', pesosNativos, ['frequencia', 'atraso', 'padrao']);
        }
        const pesosBaseMotor = legacyLotomaniaScoringOnly ? this.weights : pesosNativos;

        const fatorFrequencia = aprendidos.frequencia;

        const fatoresAtraso = [
            aprendidos.atraso,
            aprendidos.atrasoRelativo,
            aprendidos.regularidadeAtraso
        ];

        const somaAtraso = fatoresAtraso.reduce(
            (soma, valor) => soma + valor,
            0
        );

        const fatorAtraso =
            somaAtraso / fatoresAtraso.length;

        const fatorPadrao =
            aprendidos.suportePadrao;

        const pesosBrutos = {
            frequencia:
                pesosBaseMotor.frequencia * fatorFrequencia,
            atraso:
                pesosBaseMotor.atraso * fatorAtraso,
            padrao:
                pesosBaseMotor.padrao * fatorPadrao
        };

        const soma = Object.values(pesosBrutos).reduce(
            (total, valor) => total + valor,
            0
        );

        if (
            !Number.isFinite(soma) ||
            soma <= 0
        ) {
            throw new Error(
                `[SpecialistEngine] Não foi possível normalizar os pesos adaptativos da Especialista. Soma=${soma}.`
            );
        }

        return {
            frequencia: pesosBrutos.frequencia / soma,
            atraso: pesosBrutos.atraso / soma,
            padrao: pesosBrutos.padrao / soma
        };
    }

    /**
     * Seleciona números SEM diversificação
     * Usado para gerar candidatos independentes
     */
    private selecionarNumerosSemDiversificacao(
        scores: ScoreItem[],
        quantidade: number,
        seed: number
    ): number[] {
        // A seleção deve operar exatamente sobre o universo reduzido pelo CandidatePool.
        // Normalizar antes de reduzir fazia a estratégia receber até 100 candidatos,
        // enquanto poolSize era informado como maxNumero (99 na Lotomania), causando
        // divergência de contrato e ignorando o pool calculado.
        const pool = this.candidatePool.criarPool(scores, this.config.lotteryType);
        if (pool.length < quantidade) {
            throw new Error(
                `[SpecialistEngine] Pool insuficiente para ${this.config.lotteryType}: ` +
                `${pool.length} candidatos para selecionar ${quantidade}.`
            );
        }

        const pesos = this.scoreNormalizer.normalizar(pool);
        const selecionados = this.selectionStrategy.selecionar(
            pesos,
            quantidade,
            { seed, poolSize: pool.length }
        );
        return selecionados;
    }

    private obterResumoPesosAdaptativos(): string {
        const pesos = this.obterPesosAdaptativos();

        return (
            `F ${ (pesos.frequencia * 100).toFixed(1)}% | ` +
            `A ${ (pesos.atraso * 100).toFixed(1)}% | ` +
            `P ${ (pesos.padrao * 100).toFixed(1)}%`
        );
    }

    // ============================================
    // MÉTODOS DE VALIDAÇÃO
    // ============================================

    /**
     * Valida dependências no construtor
     */
    private validarDependencias(): void {
        if (!this.dados) {
            throw new Error(
                '[SpecialistEngine] Dados históricos não carregados.'
            );
        }
    }

    /**
     * Valida contexto antes de gerar jogos
     */
    private validarContexto(): void {
        if (!this.context) {
            throw new Error(
                '[SpecialistEngine] StatisticsContext não foi inicializado. ' +
                `Dados disponíveis: ${this.dados?.length || 0} concursos.`
            );
        }
    }

    /**
     * Valida quantidade de dados (mínimo 10 concursos)
     */
    private validarDadosSuficientes(): void {
        if (this.dados.length < 10) {
            throw new Error(
                `[SpecialistEngine] Dados insuficientes: ${this.dados.length} concursos. ` +
                'Mínimo esperado: 10 concursos para análise especialista.'
            );
        }
    }

    /**
     * Valida quantidade de jogos
     */
    private validarQuantidade(quantidade: number): void {
        if (quantidade <= 0) {
            throw new Error(
                `[SpecialistEngine] Quantidade inválida: ${quantidade}. ` +
                'Deve ser maior que 0.'
            );
        }

        if (quantidade > 100) {
            throw new Error(
                `[SpecialistEngine] Quantidade excede o limite: ${quantidade}. ` +
                'Máximo permitido: 100 jogos por chamada.'
            );
        }
    }

    // ============================================
    // MÉTODOS DE OBTENÇÃO DE ANALISADORES
    // ============================================

    /**
     * Obtém FrequencyAnalyzer com validação
     */
    private obterFrequency(): FrequencyAnalyzer {
        if (!this.context) {
            throw new Error(
                '[SpecialistEngine] StatisticsContext indisponível ao obter FrequencyAnalyzer.'
            );
        }

        if (!this.context.frequency) {
            throw new Error(
                '[SpecialistEngine] FrequencyAnalyzer não foi inicializado.'
            );
        }

        return this.context.frequency;
    }

    /**
     * Obtém DelayAnalyzer com validação
     */
    private obterDelay(): DelayAnalyzer {
        if (!this.context) {
            throw new Error(
                '[SpecialistEngine] StatisticsContext indisponível ao obter DelayAnalyzer.'
            );
        }

        if (!this.context.delay) {
            throw new Error(
                '[SpecialistEngine] DelayAnalyzer não foi inicializado.'
            );
        }

        return this.context.delay;
    }

    /**
     * Obtém DispersionAnalyzer com validação
     */
    private obterDispersion(dispersao: number): DispersionAnalyzer {
        if (!this.context) {
            throw new Error(
                '[SpecialistEngine] StatisticsContext indisponível ao obter DispersionAnalyzer.'
            );
        }

        if (!this.context.dispersion) {
            throw new Error(
                '[SpecialistEngine] DispersionAnalyzer não foi inicializado.'
            );
        }

        const dispersion = this.context.dispersion;
        dispersion.setWindowSize(dispersao);
        
        return dispersion;
    }

    /**
     * Obtém PatternAnalyzer com validação
     */
    private obterPatterns(): PatternAnalyzer {
        if (!this.context) {
            throw new Error(
                '[SpecialistEngine] StatisticsContext indisponível ao obter PatternAnalyzer.'
            );
        }

        if (!this.context.patterns) {
            throw new Error(
                '[SpecialistEngine] PatternAnalyzer não foi inicializado.'
            );
        }

        return this.context.patterns;
    }

    // ============================================
    // MÉTODOS DE CONFIGURAÇÃO
    // ============================================

    /**
     * Define o multiplicador de candidatos
     */
    setCandidatoMultiplier(multiplier: number): void {
        if (multiplier < 1) {
            throw new Error(
                `[SpecialistEngine] Multiplicador inválido: ${multiplier}. Deve ser >= 1.`
            );
        }
        this.candidatoMultiplier = multiplier;
    }

    /**
     * Obtém o multiplicador de candidatos atual
     */
    getCandidatoMultiplier(): number {
        return this.candidatoMultiplier;
    }

    /**
     * Atualiza os pesos do score
     * 
     * Nota: A soma dos pesos deve ser 1
     */
    setWeights(weights: Partial<typeof this.weights>): void {
        const novosPesos = {
            ...this.weights,
            ...weights
        };

        // Valida soma dos pesos
        const soma = Object.values(novosPesos).reduce((acc, val) => acc + val, 0);
        if (Math.abs(soma - 1) > 0.001) {
            throw new Error(
                `[SpecialistEngine] Soma dos pesos é ${soma.toFixed(3)}, esperado 1.`
            );
        }

        this.weights = novosPesos;
    }

    /**
     * Obtém os pesos atuais
     */
    getWeights(): typeof this.weights {
        return { ...this.weights };
    }

    /**
     * Define o fator de penalidade da dispersão
     */
    setDispersionPenaltyFactor(factor: number): void {
        if (factor < 0) {
            throw new Error(
                `[SpecialistEngine] Fator de penalidade inválido: ${factor}. Deve ser >= 0.`
            );
        }
        this.dispersionPenaltyFactor = factor;
    }

    /**
     * Obtém o fator de penalidade atual
     */
    getDispersionPenaltyFactor(): number {
        return this.dispersionPenaltyFactor;
    }

    /**
     * Valida se os pesos são válidos
     */
    validarPesos(): boolean {
        const soma = Object.values(this.weights).reduce((acc, val) => acc + val, 0);
        return Math.abs(soma - 1) < 0.001;
    }
}

// ============================================
// SEÇÃO 5: EXPORTS
// ============================================
export default SpecialistEngine;
