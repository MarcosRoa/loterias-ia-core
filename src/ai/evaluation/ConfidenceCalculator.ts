// ============================================
// CAMINHO: src/ai/evaluation/ConfidenceCalculator.ts
// DATA: 11/11/2026
// MOTIVO: Desativar a métrica legada que misturava tamanho da amostra e qualidade estrutural sob o nome de confiança.
// ============================================
// IMPLEMENTA:
// - Compatibilidade nominal temporária para localizar chamadas legadas.
// - Falha explícita se algum módulo ainda tentar calcular confiança sem backtest.
// - Direciona qualidade dos dados para DataQualityAnalyzer.
// - Direciona desempenho preditivo para PredictionEvidence e relatórios Walk-Forward.
// ============================================

/**
 * @deprecated Não utilizar para produzir percentuais. A classe existe apenas
 * para que chamadas antigas falhem com uma mensagem explícita durante a migração.
 */
export class ConfidenceCalculator {
    calcularCompleta(..._args: unknown[]): never {
        throw new Error(
            'ConfidenceCalculator foi desativado: qualidade de dados deve usar DataQualityAnalyzer; desempenho preditivo exige relatório Walk-Forward validado.'
        );
    }

    calcular(..._args: unknown[]): never {
        throw new Error('ConfidenceCalculator.calcular foi desativado.');
    }

    calcularPorQuantidade(..._args: unknown[]): never {
        throw new Error('Quantidade de concursos não é confiança preditiva. Use DataQualityAnalyzer.');
    }

    calcularPorQualidade(..._args: unknown[]): never {
        throw new Error('Qualidade estrutural não é confiança preditiva. Use DataQualityAnalyzer.');
    }

    calcularPorFiltros(..._args: unknown[]): never {
        throw new Error('Quantidade de filtros não é confiança preditiva.');
    }

    calcularEstabilidade(..._args: unknown[]): never {
        throw new Error('Estabilidade descritiva não é confiança preditiva. Use DataQualityAnalyzer.');
    }

    calcularQualidadeDosDados(..._args: unknown[]): never {
        throw new Error('Use DataQualityAnalyzer.analyze para diagnóstico estrutural.');
    }

    explicarConfianca(..._args: unknown[]): never {
        throw new Error('Não há classificação de confiança sem evidência preditiva fora da amostra.');
    }
}
