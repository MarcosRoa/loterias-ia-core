/** CP31-PROD-02 | Classificação de falhas de leitura e cobertura. */

// ============================================
// CAMINHO: src/statistics/StatisticsEngine.ts
// DATA: 05/11/2026
// ============================================
// ORQUESTRADOR DE ESTATÍSTICAS
// ============================================
// MOTIVO DA IMPLANTAÇÃO:
// Utilizar o mesmo contrato temporal da IA,
// preservar o alinhamento dos dados e garantir
// consistência entre filtros e estatísticas.
// ============================================

import { FrequencyAnalyzer } from './analyzers/FrequencyAnalyzer';
import { DelayAnalyzer } from './analyzers/DelayAnalyzer';
import { PairsAnalyzer } from './analyzers/PairsAnalyzer';
import { TriplesAnalyzer } from './analyzers/TriplesAnalyzer';
import { HeatmapAnalyzer } from './analyzers/HeatmapAnalyzer';
import { TrendAnalyzer } from './analyzers/TrendAnalyzer';
import { EntropyAnalyzer } from './analyzers/EntropyAnalyzer';
import { DistributionAnalyzer } from './analyzers/DistributionAnalyzer';
import { GroupAnalyzer } from './analyzers/GroupAnalyzer';
import { ParityAnalyzer } from './analyzers/ParityAnalyzer';
import { SequenceAnalyzer } from './analyzers/SequenceAnalyzer';
import { ExtrasAnalyzer } from './analyzers/ExtrasAnalyzer';

import { CsvParser } from './utils/CsvParser';
import { Normalizer } from './utils/Normalizer';

import { OperationalStorageError } from '../ai/services/OperationalPaths';
import { normalizePeriod } from '../ai/config/periods';
import type { StatisticsResult } from './models/StatisticsResult';

export class StatisticsEngine {
    private csvParser: CsvParser;
    private normalizer: Normalizer;
    private extrasAnalyzer: ExtrasAnalyzer;

    constructor() {
        this.csvParser = new CsvParser();
        this.normalizer = new Normalizer();
        this.extrasAnalyzer = new ExtrasAnalyzer();
    }

    async calculate(
        lottery: string,
        period: string | number,
        referenceDate?: Date
    ): Promise<StatisticsResult> {

        try {
            // ============================================
            // 1. NORMALIZAR O PERÍODO OFICIAL
            // ============================================

            const periodNormalized = normalizePeriod(period);

            // ============================================
            // 2. CARREGAR HISTÓRICO COMPLETO
            // ============================================

            const context = await this.csvParser.load(lottery);

            if (!context) {
                return {
                    success: false,
                    errorCode:'CSV_DATA_INVALID',error: `Arquivo CSV para ${lottery} não encontrado.`
                };
            }

            const {
                concursos,
                dados,
                datas,
                config,
                dadosExtras
            } = context;

            if (
                dados.length !== datas.length ||
                dados.length !== concursos.length
            ) {
                throw new Error(
                    `[StatisticsEngine] Histórico desalinhado: ` +
                    `concursos=${concursos.length}, ` +
                    `dados=${dados.length}, datas=${datas.length}.`
                );
            }

            if (
                dadosExtras &&
                dadosExtras.length > 0 &&
                dadosExtras.length !== dados.length
            ) {
                throw new Error(
                    '[StatisticsEngine] Dados extras desalinhados com o histórico.'
                );
            }

            if (dados.length === 0) {
                return {
                    success: false,
                    errorCode:'PERIOD_INSUFFICIENT_DATA',error: `Nenhum dado encontrado para ${lottery}.`
                };
            }

            // ============================================
            // 3. APLICAR O CONTEXTO TEMPORAL
            // ============================================

            const normalized = this.normalizer.filterByPeriod(
                dados,
                datas,
                periodNormalized,
                referenceDate
            );

            const dadosFiltrados = normalized.dadosFiltrados;
            const datasFiltradas = normalized.datasFiltradas;

            if (normalized.eligibility === 'insufficient-history') {
                return {
                    success: false,
                    errorCode:'PERIOD_UNAVAILABLE',error: `Período ${periodNormalized} indisponível para ${lottery}. ` +
                        `O histórico começa em ${normalized.historyFirstDate ?? 'data não identificada'}; ` +
                        `a janela integral exige início em ${normalized.requestedStartDate ?? 'data não identificada'}. ` +
                        `Disponibilidade prevista a partir de ${normalized.minimumAvailableDate ?? 'data a determinar'}.`,
                    periodAvailability: {
                        status: 'insufficient-history',
                        period: periodNormalized,
                        requestedStartDate: normalized.requestedStartDate,
                        historyFirstDate: normalized.historyFirstDate,
                        historyLastDate: normalized.historyLastDate,
                        minimumAvailableDate: normalized.minimumAvailableDate
                    }
                };
            }

            if (normalized.eligibility === 'insufficient-data' || dadosFiltrados.length === 0) {
                return {
                    success: false,
                    errorCode:'PERIOD_INSUFFICIENT_DATA',
                    error: normalized.eligibility === 'insufficient-data'
                        ? `Não há histórico disponível para ${lottery}; o período ${periodNormalized} não pode ser calculado.`
                        : `Nenhum dado encontrado no período ${periodNormalized} para ${lottery}.`,
                    ...(normalized.eligibility === 'insufficient-data' ? {
                        periodAvailability: {
                            status: 'insufficient-data' as const,
                            period: periodNormalized,
                            requestedStartDate: normalized.requestedStartDate,
                            historyFirstDate: normalized.historyFirstDate,
                            historyLastDate: normalized.historyLastDate,
                            minimumAvailableDate: normalized.minimumAvailableDate
                        }
                    } : {})
                };
            }

            // ============================================
            // 4. PRESERVAR O ALINHAMENTO DOS EXTRAS
            // ============================================

            const dadosExtrasFiltrados = dadosExtras &&
                dadosExtras.length > 0
                ? normalized.indicesSelecionados.map(
                    index => dadosExtras[index]
                )
                : [];

            // ============================================
            // 5. CONFIGURAÇÃO DA MODALIDADE
            // ============================================

            const maxNumero = config.maxNumero;
            const incluirZero = config.incluirZero || false;

            // ============================================
            // 6. INSTANCIAR ANALISADORES
            // ============================================

            const frequencyAnalyzer = new FrequencyAnalyzer();
            const delayAnalyzer = new DelayAnalyzer();
            const pairsAnalyzer = new PairsAnalyzer();
            const triplesAnalyzer = new TriplesAnalyzer();
            const heatmapAnalyzer = new HeatmapAnalyzer();
            const trendAnalyzer = new TrendAnalyzer();
            const entropyAnalyzer = new EntropyAnalyzer();
            const distributionAnalyzer = new DistributionAnalyzer();
            const groupAnalyzer = new GroupAnalyzer();
            const parityAnalyzer = new ParityAnalyzer();
            const sequenceAnalyzer = new SequenceAnalyzer();

            // ============================================
            // 7. EXECUTAR ANÁLISES
            // ============================================

            const maisSorteados = frequencyAnalyzer.analyze(
                dadosFiltrados,
                maxNumero,
                incluirZero
            );

            const menosSorteados = frequencyAnalyzer.getLeastFrequent(
                dadosFiltrados,
                maxNumero,
                incluirZero
            );

            const atraso = delayAnalyzer.analyze(
                dadosFiltrados,
                maxNumero,
                incluirZero
            );

            const duplas = pairsAnalyzer.analyze(dadosFiltrados);
            const triplas = triplesAnalyzer.analyze(dadosFiltrados);

            // A Super Sete preserva as sete posições.
            const columns = lottery.toLowerCase() === 'supersete'
                ? heatmapAnalyzer.analyze(dadosFiltrados, 7, 9)
                : undefined;

            // Mantém os últimos 30 concursos como indicador
            // de curto prazo. A evolução das janelas de tendência
            // será feita em uma etapa específica.
            const tendencia = trendAnalyzer.analyze(
                dadosFiltrados,
                maxNumero,
                incluirZero,
                30
            );

            const entropia = entropyAnalyzer.analyze(
                dadosFiltrados,
                maxNumero,
                incluirZero
            );

            const distribuicao = distributionAnalyzer.analyze(
                dadosFiltrados,
                maxNumero,
                incluirZero
            );

            const grupos = groupAnalyzer.analyze(
                dadosFiltrados,
                maxNumero,
                incluirZero
            );

            const paridade = parityAnalyzer.analyze(dadosFiltrados);
            const sequencias = sequenceAnalyzer.analyze(dadosFiltrados);

            // ============================================
            // 8. ANALISAR ELEMENTOS EXTRAS
            // ============================================

            const extrasResult = this.extrasAnalyzer.analyze(
                lottery,
                dadosFiltrados,
                dadosExtrasFiltrados
            );

            // Mantém o formato DD/MM/AAAA esperado pela
            // interface que já consome esse serviço.
            const dataInicio = datasFiltradas[0] || 'N/A';
            const dataFim = datasFiltradas[datasFiltradas.length - 1] || 'N/A';

            // ============================================
            // 9. MONTAR RESULTADO
            // ============================================

            const result: StatisticsResult = {
                success: true,

                // Total do histórico original, antes do filtro.
                totalDraws: dados.length,

                // Total efetivamente utilizado na análise.
                filteredDraws: dadosFiltrados.length,

                dataInicio,
                dataFim,

                maisSorteados,
                menosSorteados,
                duplas,
                triplas,
                atraso,
                tendencia,
                entropia,
                distribuicao,
                grupos,
                paridade,
                sequencias
            };

            // ============================================
            // 10. ELEMENTOS EXTRAS POR MODALIDADE
            // ============================================

            if (lottery === 'timemania' && extrasResult.times) {
                result.elementosExtras = extrasResult.times.ranking.map(
                    (item: any) => ({
                        nome: item.time,
                        quantidade: item.quantidade
                    })
                );

                result.timemania = extrasResult;
                result.nomeElemento = 'Time do Coração';
            }

            if (lottery === 'milionaria' && extrasResult.trevos) {
                result.trevos = extrasResult.trevos;
                result.nomeElemento = 'Trevo';
            }

            if (lottery === 'diadesorte' && extrasResult.meses) {
                const ranking = extrasResult.meses.ranking || [];

                result.elementosExtras = ranking.map((item: any) => ({
                    nome: String(item.mes),
                    quantidade: item.quantidade
                }));

                result.nomeElemento = 'Mês de Sorte';
            }

            if (columns) {
                result.columns = columns;
            }

            return result;

        } catch (error) {
            console.error(
                `[StatisticsEngine] Erro na análise de ${lottery}:`,
                error
            );

            return {
                success: false,
                errorCode:error instanceof OperationalStorageError?'OPERATIONAL_STORAGE_UNAVAILABLE':error instanceof Error&&/\[(CsvLoader|\w+Parser)\]/.test(error.message)?'CSV_DATA_INVALID':'STATISTICS_FAILURE',
                error: error instanceof Error
                    ? error.message
                    : 'Erro desconhecido ao calcular estatísticas.'
            };
        }
    }
}
