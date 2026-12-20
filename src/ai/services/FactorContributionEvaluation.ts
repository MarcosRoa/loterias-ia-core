// ============================================
// CAMINHO: src/ai/services/FactorContributionEvaluation.ts
// DATA: 11/11/2026
// MOTIVO: Medir a contribuição marginal de cada fator no ranking composto usando ablação pareada por concurso fora da amostra.
// ============================================
// IMPLEMENTA:
// - Comparação do modelo completo contra versões sem um fator por vez.
// - Normalização da pontuação pelo total de pesos ativos em cada cenário.
// - Métrica de acertos Top-K por concurso, com desempate determinístico.
// - Diferença pareada por concurso e intervalo t bilateral de 95%.
// - Classificação como contribuição positiva, negativa ou inconclusiva.
// - Nenhuma alteração automática de pesos ou publicação de modelos.
// ============================================

export interface FactorContributionCandidate {
    numero: number;
    features: Record<string, number>;
}

export interface FactorContributionDraw {
    /** Identificador único do concurso no segmento de avaliação. */
    concursoId: string | number;
    /** Features calculadas exclusivamente com dados anteriores ao concurso avaliado. */
    candidatos: FactorContributionCandidate[];
    /** Resultado real revelado somente para pontuar as previsões já calculadas. */
    numerosReais: number[];
}

export interface FactorContributionInput {
    concursos: FactorContributionDraw[];
    pesos: Record<string, number>;
    quantidadeSelecionada: number;
}

export type FactorContributionStatus = 'positive' | 'negative' | 'inconclusive';

export interface FactorContributionResult {
    fator: string;
    concursosAvaliados: number;
    mediaDeltaAcertos: number;
    desvioPadraoDelta: number | null;
    erroPadraoDelta: number | null;
    intervaloConfianca95: { inferior: number; superior: number } | null;
    status: FactorContributionStatus;
}

export interface FactorContributionReport {
    concursosAvaliados: number;
    mediaAcertosModeloCompleto: number;
    fatores: FactorContributionResult[];
}

interface DrawDelta {
    completo: number;
    semFator: number;
    delta: number;
}

export class FactorContributionEvaluation {
    public avaliar(input: FactorContributionInput): FactorContributionReport {
        this.validarInput(input);

        const nomesFatores = Object.keys(input.pesos).sort();
        const deltasPorFator = new Map<string, DrawDelta[]>();
        nomesFatores.forEach(nome => deltasPorFator.set(nome, []));

        let somaAcertosCompletos = 0;
        let concursosAvaliados = 0;

        for (const concurso of input.concursos) {
            const rankingCompleto = this.ranquear(
                concurso.candidatos,
                input.pesos,
                input.quantidadeSelecionada
            );
            const acertosCompletos = this.contarAcertos(rankingCompleto, concurso.numerosReais);
            somaAcertosCompletos += acertosCompletos;
            concursosAvaliados++;

            for (const fator of nomesFatores) {
                const pesosSemFator = { ...input.pesos };
                delete pesosSemFator[fator];
                const rankingSemFator = this.ranquear(
                    concurso.candidatos,
                    pesosSemFator,
                    input.quantidadeSelecionada
                );
                const acertosSemFator = this.contarAcertos(rankingSemFator, concurso.numerosReais);
                // Delta > 0 significa que o modelo completo supera o modelo sem o fator.
                deltasPorFator.get(fator)!.push({
                    completo: acertosCompletos,
                    semFator: acertosSemFator,
                    delta: acertosCompletos - acertosSemFator
                });
            }
        }

        const fatores = nomesFatores.map(fator =>
            this.resumirFator(fator, deltasPorFator.get(fator)!)
        );

        return {
            concursosAvaliados,
            mediaAcertosModeloCompleto: concursosAvaliados > 0
                ? somaAcertosCompletos / concursosAvaliados
                : 0,
            fatores
        };
    }

    private ranquear(
        candidatos: FactorContributionCandidate[],
        pesos: Record<string, number>,
        quantidade: number
    ): number[] {
        const chaves = Object.keys(pesos);
        const somaPesos = chaves.reduce((total, chave) => total + pesos[chave], 0);
        if (!Number.isFinite(somaPesos) || somaPesos <= 0) {
            throw new Error('[FactorContributionEvaluation] Soma de pesos ativos deve ser positiva.');
        }

        return candidatos.map(candidato => {
            const score = chaves.reduce(
                (total, chave) => total + candidato.features[chave] * pesos[chave],
                0
            ) / somaPesos;
            return { numero: candidato.numero, score };
        }).sort((a, b) => b.score - a.score || a.numero - b.numero)
            .slice(0, quantidade)
            .map(item => item.numero);
    }

    private resumirFator(fator: string, deltas: DrawDelta[]): FactorContributionResult {
        const valores = deltas.map(item => item.delta);
        const media = this.media(valores);
        if (valores.length < 2) {
            return {
                fator,
                concursosAvaliados: valores.length,
                mediaDeltaAcertos: media,
                desvioPadraoDelta: null,
                erroPadraoDelta: null,
                intervaloConfianca95: null,
                status: 'inconclusive'
            };
        }

        const desvio = this.desvioPadraoAmostral(valores);
        const erro = desvio / Math.sqrt(valores.length);
        const margem = this.tCritico95(valores.length - 1) * erro;
        const intervalo = { inferior: media - margem, superior: media + margem };
        const status: FactorContributionStatus = intervalo.inferior > 0
            ? 'positive'
            : intervalo.superior < 0
                ? 'negative'
                : 'inconclusive';

        return {
            fator,
            concursosAvaliados: valores.length,
            mediaDeltaAcertos: media,
            desvioPadraoDelta: desvio,
            erroPadraoDelta: erro,
            intervaloConfianca95: intervalo,
            status
        };
    }

    private validarInput(input: FactorContributionInput): void {
        if (!input || !Array.isArray(input.concursos) || input.concursos.length === 0) {
            throw new Error('[FactorContributionEvaluation] Informe ao menos um concurso de avaliação.');
        }
        if (!input.pesos || typeof input.pesos !== 'object' || Array.isArray(input.pesos)) {
            throw new Error('[FactorContributionEvaluation] Pesos inválidos.');
        }
        const chaves = Object.keys(input.pesos);
        if (chaves.length < 2 || chaves.some(chave => !chave.trim())) {
            throw new Error('[FactorContributionEvaluation] São necessários ao menos dois fatores nomeados.');
        }
        if (Object.values(input.pesos).some(peso => !Number.isFinite(peso) || peso < 0) ||
            Object.values(input.pesos).reduce((total, peso) => total + peso, 0) <= 0) {
            throw new Error('[FactorContributionEvaluation] Todos os pesos devem ser finitos, não negativos e ter soma positiva.');
        }
        if (!Number.isInteger(input.quantidadeSelecionada) || input.quantidadeSelecionada < 1) {
            throw new Error('[FactorContributionEvaluation] quantidadeSelecionada deve ser inteiro positivo.');
        }

        const ids = new Set<string>();
        for (const [indice, concurso] of input.concursos.entries()) {
            if (concurso.concursoId === undefined || concurso.concursoId === null ||
                !['string', 'number'].includes(typeof concurso.concursoId)) {
                throw new Error(`[FactorContributionEvaluation] concursoId inválido no índice ${indice}.`);
            }
            const id = String(concurso.concursoId);
            if (ids.has(id)) throw new Error(`[FactorContributionEvaluation] Concurso duplicado: ${id}.`);
            ids.add(id);
            if (!Array.isArray(concurso.candidatos) || concurso.candidatos.length < input.quantidadeSelecionada ||
                !Array.isArray(concurso.numerosReais) || concurso.numerosReais.length === 0) {
                throw new Error(`[FactorContributionEvaluation] Dados incompletos no concurso ${id}.`);
            }
            const numeros = new Set<number>();
            for (const candidato of concurso.candidatos) {
                if (!Number.isInteger(candidato.numero) || candidato.numero < 0 || numeros.has(candidato.numero)) {
                    throw new Error(`[FactorContributionEvaluation] Número candidato inválido ou duplicado no concurso ${id}.`);
                }
                numeros.add(candidato.numero);
                if (!candidato.features || Object.keys(candidato.features).length !== chaves.length ||
                    chaves.some(chave => !Number.isFinite(candidato.features[chave]) ||
                        candidato.features[chave] < 0 || candidato.features[chave] > 1)) {
                    throw new Error(`[FactorContributionEvaluation] Features ausentes ou fora de [0,1] no concurso ${id}.`);
                }
            }
            if (concurso.numerosReais.some(numero => !Number.isInteger(numero) || numero < 0)) {
                throw new Error(`[FactorContributionEvaluation] Resultado real inválido no concurso ${id}.`);
            }
        }
    }

    private contarAcertos(previstos: number[], reais: number[]): number {
        const conjunto = new Set(reais);
        return previstos.reduce((total, numero) => total + (conjunto.has(numero) ? 1 : 0), 0);
    }

    private media(valores: number[]): number {
        return valores.length ? valores.reduce((total, valor) => total + valor, 0) / valores.length : 0;
    }

    private desvioPadraoAmostral(valores: number[]): number {
        const media = this.media(valores);
        return Math.sqrt(valores.reduce((total, valor) => total + (valor - media) ** 2, 0) / (valores.length - 1));
    }

    private tCritico95(gl: number): number {
        const tabela: Record<number, number> = {
            1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571,
            6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228,
            11: 2.201, 12: 2.179, 13: 2.160, 14: 2.145, 15: 2.131,
            16: 2.120, 17: 2.110, 18: 2.101, 19: 2.093, 20: 2.086,
            21: 2.080, 22: 2.074, 23: 2.069, 24: 2.064, 25: 2.060,
            26: 2.056, 27: 2.052, 28: 2.048, 29: 2.045, 30: 2.042
        };
        return tabela[gl] ?? 2.05;
    }
}
