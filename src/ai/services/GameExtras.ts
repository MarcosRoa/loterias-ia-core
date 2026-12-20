/**
 * CAMINHO: src/ai/services/GameExtras.ts
 * DATA: 21/11/2026
 * MOTIVO: Delegar Time do Coração à inteligência categórica independente da Timemania.
 * RESPONSABILIDADE: Manter geração dos elementos auxiliares sem misturar dimensões categóricas e numéricas.
 */
// ============================================
// CAMINHO: src/ai/services/GameExtras.ts
// ============================================
// SERVIÇO DE ELEMENTOS EXTRAS - CORRIGIDO
// ============================================

import { RandomGenerator } from './RandomGenerator';
import { EngineLearningBridge } from './EngineLearningBridge';
import { selectTimemaniaTeam, type TimemaniaTeamStrategy } from './TimemaniaTeamAnalytics';
import { TimemaniaRuntimeWeightAdapter } from './TimemaniaRuntimeWeightAdapter';
import { selectDiaDeSorteMonth, type DiaDeSorteMonthStrategy, type DiaDeSortePeriod } from './DiaDeSorteMonthAnalytics';
import { EngineRuntimeWeightResolver } from './EngineRuntimeWeightResolver';
import { normalizePeriod } from '../config/periods';

export class GameExtras {
    private random: RandomGenerator;

    constructor(random: RandomGenerator) {
        this.random = random;
    }

    gerarTime(
        seed: number,
        dadosTimes?: string[],
        strategy: TimemaniaTeamStrategy = 'balanced',
        period: string | number = 'all'
    ): string | null {
        if (!dadosTimes || dadosTimes.length === 0) {
            throw new Error('[GameExtras] Histórico de Time do Coração ausente para Timemania.');
        }
        const engine = strategy === 'smartRandom' ? 'smartrandom' : strategy;
        const resolved = new TimemaniaRuntimeWeightAdapter().resolve('team', engine, period as any);
        return selectTimemaniaTeam(dadosTimes, seed, strategy, resolved.engineWeights ?? resolved.weights);
    }

    gerarTrevos(seed: number, dadosTrevos: { trevos: number[] }[] | undefined, engine?: string, period?: string | number): number[] {
        if (!dadosTrevos || dadosTrevos.length === 0) {
            throw new Error('[GameExtras] Histórico de trevos ausente para +Milionária.');
        }
        if (!engine || !period) throw new Error('[GameExtras] Motor e período são obrigatórios para resolver os pesos posicionais da +Milionária.');
        // A ponte resolve Trevo 1 e Trevo 2 por arquivos distintos: loteria + período + motor + posição.
        return new EngineLearningBridge().selecionarTrevosMilionaria(dadosTrevos, seed, { loteria: 'milionaria', period, engine });
    }

    gerarMes(
        seed: number,
        dadosMeses?: number[],
        strategy: DiaDeSorteMonthStrategy | 'smartrandom' = 'balanced',
        period: DiaDeSortePeriod | string | number = 'all'
    ): number {
        if (!dadosMeses || dadosMeses.length === 0) {
            throw new Error('[GameExtras] Histórico do Mês da Sorte ausente para Dia de Sorte.');
        }
        const engine = strategy === 'smartRandom' || strategy === 'smartrandom' ? 'smartrandom' : strategy;
        const analyticsStrategy: DiaDeSorteMonthStrategy = strategy === 'smartrandom' ? 'smartRandom' : strategy;
        const canonicalPeriod = normalizePeriod(period);
        const resolved = new EngineRuntimeWeightResolver().resolve('diadesorte', canonicalPeriod, engine, undefined, 'month');
        const w = resolved.engineWeights ?? resolved.weights;
        return selectDiaDeSorteMonth(dadosMeses, seed, analyticsStrategy, canonicalPeriod, { frequency: w.frequency, delay: w.delay, recent: w.recent, transition: w.transition, stability: w.stability });
    }


    gerarLoteca(seed: number): string[] {
        const opcoes = ['1', 'X', '2'];
        const resultados: string[] = [];
        for (let i = 0; i < 14; i++) {
            const idx = Math.floor(this.random.next(seed + i) * 3);
            resultados.push(opcoes[idx]);
        }
        return resultados;
    }
}
