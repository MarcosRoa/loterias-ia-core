// ============================================
// CAMINHO: src/ai/services/FactorEvaluation.ts
// DATA: 11/11/2026
// MOTIVO: Acrescentar estimativa de incerteza do desempenho médio entre concursos independentes, sem misturar observações de concursos distintos.
// ============================================
// IMPLEMENTA:
// - Avaliação individual dos fatores sem alterar pesos ou motores de geração.
// - Contagem de concursos distintos somente quando todos os registros possuem origem válida.
// - Cálculo da AUC separadamente dentro de cada concurso.
// - Agregação do desempenho pela média das unidades independentes (concursos).
// - Bloqueio conservador da métrica quando os metadados de origem são incompletos.
// - Intervalo de confiança bilateral de 95% para o desempenho médio por concurso.
// - Erro-padrão e desvio-padrão calculados entre concursos avaliáveis.
// - Intervalo indisponível quando não há concursos suficientes para estimar variância.
// - Manutenção das métricas descritivas existentes para compatibilidade.
// ============================================

export interface FactorEvaluationInput {
    numero: number;
    fator: number;
    resultadoReal: boolean;
    /** Índice do concurso de origem; obrigatório para avaliação independente por concurso. */
    concursoIndex?: number;
}

export interface FactorEvaluationResult {
    fator: string;
    amostras: number;
    /** Concursos distintos; null quando não há metadado de origem completo. */
    concursos?: number | null;
    /** Concursos que continham positivos e negativos e entraram na AUC agregada. */
    concursosAvaliados?: number;
    /** AUC média calculada dentro de cada concurso, sem comparações entre concursos. */
    aucMediaPorConcurso?: number | null;
    /** Desvio-padrão amostral do desempenho [-1, 1] entre concursos. */
    desvioPadraoDesempenho?: number | null;
    /** Erro-padrão da média do desempenho entre concursos. */
    erroPadraoDesempenho?: number | null;
    /** Limites do IC bilateral de 95%; null quando n < 2. */
    intervaloConfianca95?: { inferior: number; superior: number } | null;
    mediaScore: number;
    acertos: number;
    erros: number;
    taxaAcerto: number;
    discriminacao: number;
    /** Escala [-1, 1], derivada da AUC média por concurso quando há origem completa. */
    desempenho: number;
}

export interface FactorEvaluationSummary {
    fatores: FactorEvaluationResult[];
    melhorFator: string | null;
    piorFator: string | null;
}

export class FactorEvaluation {
    /**
     * Avalia um fator individual.
     *
     * A unidade independente é o concurso. Scores de concursos diferentes
     * nunca são comparados entre si, pois podem ter escalas ou distribuições
     * distintas em cada janela temporal.
     */
    public avaliar(
        nomeFator: string,
        entradas: FactorEvaluationInput[]
    ): FactorEvaluationResult {
        this.validarNome(nomeFator);
        this.validarEntradas(entradas);

        if (entradas.length === 0) {
            return {
                fator: nomeFator,
                amostras: 0,
                concursos: 0,
                concursosAvaliados: 0,
                aucMediaPorConcurso: null,
                desvioPadraoDesempenho: null,
                erroPadraoDesempenho: null,
                intervaloConfianca95: null,
                mediaScore: 0,
                acertos: 0,
                erros: 0,
                taxaAcerto: 0,
                discriminacao: 0,
                desempenho: 0
            };
        }

        const possuiOrigemCompleta = entradas.every(
            item => Number.isInteger(item.concursoIndex)
        );

        const concursos = possuiOrigemCompleta
            ? new Set(entradas.map(item => item.concursoIndex as number)).size
            : null;

        const positivos = entradas.filter(item => item.resultadoReal);
        const negativos = entradas.filter(item => !item.resultadoReal);
        const acertos = positivos.length;
        const erros = negativos.length;

        const mediaScore = this.media(entradas.map(item => item.fator));
        const taxaAcerto = acertos / entradas.length;

        let desempenho = 0;
        let discriminacao = 0;
        let aucMediaPorConcurso: number | null = null;
        let concursosAvaliados = 0;
        let desvioPadraoDesempenho: number | null = null;
        let erroPadraoDesempenho: number | null = null;
        let intervaloConfianca95: { inferior: number; superior: number } | null = null;

        if (possuiOrigemCompleta) {
            const grupos = new Map<number, FactorEvaluationInput[]>();

            for (const entrada of entradas) {
                const indice = entrada.concursoIndex as number;
                const grupo = grupos.get(indice) ?? [];
                grupo.push(entrada);
                grupos.set(indice, grupo);
            }

            const desempenhosPorConcurso: number[] = [];
            const discriminacoesPorConcurso: number[] = [];

            for (const grupo of grupos.values()) {
                const scoresPositivos = grupo
                    .filter(item => item.resultadoReal)
                    .map(item => item.fator);
                const scoresNegativos = grupo
                    .filter(item => !item.resultadoReal)
                    .map(item => item.fator);

                // Um concurso sem as duas classes não informa AUC.
                if (scoresPositivos.length === 0 || scoresNegativos.length === 0) {
                    continue;
                }

                const auc = this.calcularAuc(scoresPositivos, scoresNegativos);
                desempenhosPorConcurso.push(this.clamp((2 * auc) - 1, -1, 1));
                discriminacoesPorConcurso.push(
                    this.media(scoresPositivos) - this.media(scoresNegativos)
                );
            }

            concursosAvaliados = desempenhosPorConcurso.length;
            if (concursosAvaliados > 0) {
                aucMediaPorConcurso = this.media(
                    desempenhosPorConcurso.map(value => (value + 1) / 2)
                );
                desempenho = this.clamp(
                    this.media(desempenhosPorConcurso),
                    -1,
                    1
                );
                discriminacao = this.media(discriminacoesPorConcurso);

                // A incerteza é estimada entre concursos, não entre números
                // do mesmo concurso. Com n=1 não há estimativa de variância.
                if (concursosAvaliados >= 2) {
                    desvioPadraoDesempenho = this.desvioPadraoAmostral(desempenhosPorConcurso);
                    erroPadraoDesempenho = desvioPadraoDesempenho / Math.sqrt(concursosAvaliados);
                    const tCritico = this.tCritico95(concursosAvaliados - 1);
                    const margem = tCritico * erroPadraoDesempenho;
                    intervaloConfianca95 = {
                        inferior: this.clamp(desempenho - margem, -1, 1),
                        superior: this.clamp(desempenho + margem, -1, 1)
                    };
                }
            }
        }

        // Sem origem completa, não calculamos AUC agrupada artificialmente.
        // O resultado neutro impede que dados antigos liberem aprendizado.
        return {
            fator: nomeFator,
            amostras: entradas.length,
            concursos,
            concursosAvaliados,
            aucMediaPorConcurso,
            desvioPadraoDesempenho,
            erroPadraoDesempenho,
            intervaloConfianca95,
            mediaScore,
            acertos,
            erros,
            taxaAcerto,
            discriminacao,
            desempenho
        };
    }

    /** Avalia vários fatores, preservando a ordem de entrada. */
    public avaliarFatores(
        fatores: Record<string, FactorEvaluationInput[]>
    ): FactorEvaluationSummary {
        if (!fatores || typeof fatores !== 'object' || Array.isArray(fatores)) {
            throw new Error('FactorEvaluation: fatores inválidos.');
        }

        const resultados = Object.entries(fatores).map(
            ([nome, entradas]) => this.avaliar(nome, entradas)
        );

        if (resultados.length === 0) {
            return { fatores: [], melhorFator: null, piorFator: null };
        }

        const ordenados = [...resultados].sort(
            (a, b) => b.desempenho - a.desempenho
        );

        return {
            fatores: resultados,
            melhorFator: ordenados[0].fator,
            piorFator: ordenados[ordenados.length - 1].fator
        };
    }

    /** AUC por ranks com empate = 0,5. */
    private calcularAuc(scoresPositivos: number[], scoresNegativos: number[]): number {
        const positivos = scoresPositivos.length;
        const negativos = scoresNegativos.length;
        if (positivos === 0 || negativos === 0) return 0.5;

        const observacoes = [
            ...scoresPositivos.map(score => ({ score, positivo: true })),
            ...scoresNegativos.map(score => ({ score, positivo: false }))
        ].sort((a, b) => a.score - b.score);

        let somaRanksPositivos = 0;
        let inicioGrupo = 0;

        while (inicioGrupo < observacoes.length) {
            const scoreAtual = observacoes[inicioGrupo].score;
            let fimGrupo = inicioGrupo + 1;
            while (fimGrupo < observacoes.length && observacoes[fimGrupo].score === scoreAtual) {
                fimGrupo++;
            }

            const rankMedio = ((inicioGrupo + 1) + fimGrupo) / 2;
            for (let indice = inicioGrupo; indice < fimGrupo; indice++) {
                if (observacoes[indice].positivo) somaRanksPositivos += rankMedio;
            }
            inicioGrupo = fimGrupo;
        }

        return (
            somaRanksPositivos - (positivos * (positivos + 1)) / 2
        ) / (positivos * negativos);
    }


    /** Desvio-padrão amostral entre unidades independentes (concursos). */
    private desvioPadraoAmostral(valores: number[]): number {
        if (valores.length < 2) return 0;
        const media = this.media(valores);
        const somaQuadrados = valores.reduce(
            (total, valor) => total + Math.pow(valor - media, 2),
            0
        );
        return Math.sqrt(somaQuadrados / (valores.length - 1));
    }

    /** Valores críticos t de Student para IC bilateral de 95%. */
    private tCritico95(grausLiberdade: number): number {
        const tabela: Record<number, number> = {
            1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571,
            6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228,
            11: 2.201, 12: 2.179, 13: 2.160, 14: 2.145, 15: 2.131,
            16: 2.120, 17: 2.110, 18: 2.101, 19: 2.093, 20: 2.086,
            21: 2.080, 22: 2.074, 23: 2.069, 24: 2.064, 25: 2.060,
            26: 2.056, 27: 2.052, 28: 2.048, 29: 2.045, 30: 2.042
        };
        // 2,05 é conservador para graus de liberdade acima de 30;
        // evita estreitar artificialmente o intervalo ao usar a aproximação normal.
        return tabela[grausLiberdade] ?? 2.05;
    }

    private media(valores: number[]): number {
        if (!Array.isArray(valores)) {
            throw new Error('FactorEvaluation: valores devem ser um array.');
        }
        if (valores.length === 0) return 0;
        const resultado = valores.reduce((total, valor) => total + valor, 0) / valores.length;
        if (!Number.isFinite(resultado)) {
            throw new Error('FactorEvaluation: média inválida.');
        }
        return resultado;
    }

    private validarNome(nome: string): void {
        if (typeof nome !== 'string' || nome.trim().length === 0) {
            throw new Error('FactorEvaluation: nome do fator inválido.');
        }
    }

    private validarEntradas(entradas: FactorEvaluationInput[]): void {
        if (!Array.isArray(entradas)) {
            throw new Error('FactorEvaluation: entradas devem ser um array.');
        }

        entradas.forEach((entrada, indice) => {
            if (!entrada || typeof entrada !== 'object') {
                throw new Error(`FactorEvaluation: entrada inválida no índice ${indice}.`);
            }
            if (!Number.isInteger(entrada.numero) || entrada.numero < 0) {
                throw new Error(`FactorEvaluation: número inválido no índice ${indice}.`);
            }
            if (typeof entrada.fator !== 'number' || !Number.isFinite(entrada.fator)) {
                throw new Error(`FactorEvaluation: score inválido no índice ${indice}.`);
            }
            if (entrada.concursoIndex !== undefined && (
                !Number.isInteger(entrada.concursoIndex) || entrada.concursoIndex < 0
            )) {
                throw new Error(`FactorEvaluation: concursoIndex inválido no índice ${indice}.`);
            }
            if (typeof entrada.resultadoReal !== 'boolean') {
                throw new Error(`FactorEvaluation: resultadoReal inválido no índice ${indice}.`);
            }
        });
    }

    private clamp(valor: number, minimo: number, maximo: number): number {
        if (!Number.isFinite(valor)) {
            throw new Error('FactorEvaluation: valor não finito.');
        }
        return Math.min(maximo, Math.max(minimo, valor));
    }
}
