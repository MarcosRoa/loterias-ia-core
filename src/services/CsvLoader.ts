/** CP31-PROD-02 | Leitura canônica do histórico ativo. */
/** CP31-PROD-01 | Leitura imutável de bytes e recortes canônicos para referência operacional. */
/** CAMINHO: src/services/CsvLoader.ts | PACOTE: CP30.3-B-REV1 | FINALIDADE: vincular a referência aos bytes exatos usados pelo parser. */
// ============================================
// CAMINHO: src/services/CsvLoader.ts
// DATA: 08/11/2026
// MOTIVO: Integrar a leitura do CSV ao contexto temporal canônico e expor os metadados do recorte.
// ============================================
// IMPLEMENTA:
// - Leitura pelos parsers específicos de cada modalidade.
// - Normalização dos identificadores de loteria.
// - Validação estrutural e temporal dos registros carregados.
// - Aplicação dos filtros por meio exclusivo do PeriodContext.
// - Preservação dos índices e dos metadados da janela selecionada.
// ============================================

import fs from 'fs';
import path from 'path';
import { TextDecoder } from 'node:util';

import { ParserFactory } from '../statistics/parsers/ParserFactory';
import { normalizePeriod, PeriodKey, PERIOD_KEYS } from '../ai/config/periods';
import { operationalCsvPath, operationalReferenceRoot, managedState, regularFile, OperationalStorageError } from '../ai/services/OperationalPaths';
import { PeriodContext, PeriodContextResult } from './PeriodContext';
import { DiaDeSorteDatasetContract } from '../statistics/contracts/DiaDeSorteDatasetContract';

export interface ContestGapRange { from: number; to: number; missingCount: number; }

export interface LotteryDataQuality {
    uniqueContests: number;
    firstContest: number | null;
    lastContest: number | null;
    missingContestCount: number;
    missingContestRanges: ContestGapRange[];
    /** Lacunas são reportadas, nunca preenchidas artificialmente nem confundidas com falta de cobertura temporal. */
    status: 'complete-sequence' | 'gaps-detected';
}

import { createHash } from 'node:crypto';

export interface LotteryDataset {
    concursos: number[];
    dados: number[][];
    dadosExtras: any[];
    datas: string[];
    /** Quantidade de registros selecionados pelo período. */
    totalDraws: number;
    /** Quantidade de registros no CSV original antes do filtro. */
    sourceTotalDraws?: number;
    /** SHA-256 dos bytes originais efetivamente entregues ao parser. */
    sourceSha256?: string;
    /** Contexto temporal exato utilizado no recorte. */
    period?: PeriodKey;
    referenceDate?: Date;
    periodContext?: PeriodContextResult;
    /** Diagnóstico da sequência de concursos no CSV de origem. */
    dataQuality?: LotteryDataQuality;
}

type ParsedLotteryDataset = {
    concursos: number[];
    dados: number[][];
    dadosExtras?: any[];
    datas: string[];
};

export class CsvLoader {
    /**
     * Carrega o histórico da modalidade, valida o resultado do parser e aplica o período.
     * Quando referenceDate não é informada, utiliza a última data disponível no CSV.
     */
    static load(
        lotteryType: string,
        period: string | number = 'all',
        referenceDate?: Date
    ): LotteryDataset {
        const canonicalPeriod = normalizePeriod(period);
        const csvLotteryName = CsvLoader.normalizeLotteryType(lotteryType);
        return CsvLoader.loadFromBytes(csvLotteryName, canonicalPeriod, CsvLoader.readSourceBytes(csvLotteryName), referenceDate);
    }

    /** CP31-PROD-02: recorte e referência usam exatamente a mesma cópia dos bytes. */
    static loadFromBytes(lotteryType:string, period:string|number, bytes:Buffer, referenceDate?:Date):LotteryDataset {
        return CsvLoader.filterDataset(CsvLoader.parseSnapshot(CsvLoader.normalizeLotteryType(lotteryType),bytes),normalizePeriod(period),referenceDate,true);
    }

    /** Projeta CSV e metadados a partir de uma única leitura validada. */
    static loadWithRawText(lotteryType:string):{dataset:LotteryDataset;content:string} {
        const lottery=CsvLoader.normalizeLotteryType(lotteryType),bytes=CsvLoader.readSourceBytes(lottery);
        return {dataset:CsvLoader.filterDataset(CsvLoader.parseSnapshot(lottery,bytes),'all',undefined,true),content:CsvLoader.decodeCsv(lottery,bytes)};
    }

    /** Todos os recortes são derivados da mesma leitura, sem releitura entre períodos. */
    static loadAllPeriodsFromBytes(lotteryType: string, bytes: Buffer): Record<PeriodKey, LotteryDataset> {
        const lottery = CsvLoader.normalizeLotteryType(lotteryType);
        const dataset = CsvLoader.parseSnapshot(lottery, bytes);
        return Object.fromEntries(PERIOD_KEYS.map(period => [period, CsvLoader.filterDataset(dataset, period, undefined, true)])) as Record<PeriodKey, LotteryDataset>;
    }

    static readSourceBytes(lotteryType: string): Buffer {
        const lottery = CsvLoader.normalizeLotteryType(lotteryType);
        const csvPath = operationalCsvPath(lottery);
        if (!fs.existsSync(csvPath)) throw new Error(`[CsvLoader] CSV não encontrado para "${lotteryType}" (arquivo esperado: public/csv/${lottery}.csv; caminho: ${csvPath}).`);
        regularFile(csvPath);
        const bytes=fs.readFileSync(csvPath);
        if(managedState()) {
            const hash=createHash('sha256').update(bytes).digest('hex');
            const archive=path.join(operationalReferenceRoot(),lottery,'csv',hash+'.csv');
            try{regularFile(archive);if(!fs.readFileSync(archive).equals(bytes))throw Error('Arquivo arquivado divergente.');}
            catch(e){throw new OperationalStorageError('CSV ativo não possui arquivo imutável válido; use o atualizador administrativo. '+lottery);}
        }
        return bytes;
    }

    private static parseSnapshot(csvLotteryName: string, bytes: Buffer): LotteryDataset {
        const content = CsvLoader.decodeCsv(csvLotteryName, bytes);
        const sourceSha256 = createHash('sha256').update(bytes).digest('hex');
        const parser = ParserFactory.create(csvLotteryName);
        const parsed = parser.parse(content) as ParsedLotteryDataset;

        if (csvLotteryName === 'diadesorte') DiaDeSorteDatasetContract.validate(parsed);
        CsvLoader.validateParsedDataset(csvLotteryName, parsed);

        const sourceTotalDraws = parsed.dados.length;
        const dataset: LotteryDataset = {
            concursos: parsed.concursos,
            dados: parsed.dados,
            dadosExtras: parsed.dadosExtras ?? [],
            datas: parsed.datas,
            totalDraws: sourceTotalDraws,
            sourceTotalDraws,
            sourceSha256,
            dataQuality: CsvLoader.inspectContestSequence(parsed.concursos)
        };

        // Cobertura temporal é uma regra comum às dez modalidades. Um recorte incompleto
        // retorna dataset vazio + metadados de indisponibilidade; nunca vira 'all'.
        return dataset;
    }


    /** Lê os bytes do CSV canônico e aplica a política de encoding da modalidade. */
    static readRawCsvText(lotteryType: string): string {
        return CsvLoader.readRawCsvSnapshot(lotteryType).content;
    }

    private static readRawCsvSnapshot(lotteryType:string):{content:string;sourceSha256:string} {
        const lottery = CsvLoader.normalizeLotteryType(lotteryType);
        const bytes = CsvLoader.readSourceBytes(lottery);
        return {content:CsvLoader.decodeCsv(lottery, bytes),sourceSha256:createHash('sha256').update(bytes).digest('hex')};
    }

    /**
     * Tokeniza a tabela CSV para apresentação na API. A validade semântica é
     * sempre comprovada pelo ParserFactory/CsvLoader antes desta projeção.
     * Aspas e delimitadores dentro de campos citados são preservados.
     */
    static parseRawCsvTable(content: string): { headers: string[]; records: Array<Record<string, string>> } {
        if (typeof content !== 'string' || !content.trim()) throw new Error('[CsvLoader] Conteúdo CSV vazio para projeção.');
        const lines = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
        const nonEmpty = lines.map((line, index) => ({ line, lineNumber: index + 1 })).filter(item => item.line.trim());
        if (!nonEmpty.length) throw new Error('[CsvLoader] CSV sem cabeçalho.');
        const delimiter = (nonEmpty[0].line.match(/;/g)?.length ?? 0) >= (nonEmpty[0].line.match(/,/g)?.length ?? 0) ? ';' : ',';
        const parseLine = (line: string, lineNumber: number): string[] => {
            const fields: string[] = [];
            let value = '';
            let quoted = false;
            for (let index = 0; index < line.length; index += 1) {
                const char = line[index];
                if (char === '"') {
                    if (quoted && line[index + 1] === '"') { value += '"'; index += 1; }
                    else if (quoted) quoted = false;
                    else if (value.length === 0) quoted = true;
                    else throw new Error(`[CsvLoader] Aspa fora de campo citado na linha ${lineNumber}.`);
                } else if (char === delimiter && !quoted) { fields.push(value.trim()); value = ''; }
                else value += char;
            }
            if (quoted) throw new Error(`[CsvLoader] Aspas não fechadas na linha ${lineNumber}.`);
            fields.push(value.trim());
            while (fields.length && fields[fields.length - 1] === '') fields.pop();
            return fields;
        };
        const headers = parseLine(nonEmpty[0].line, nonEmpty[0].lineNumber).map(value => value.trim());
        if (!headers.length) throw new Error('[CsvLoader] CSV sem colunas no cabeçalho.');
        const seenHeaders = new Set<string>();
        for (const header of headers) {
            // Dupla Sena tem uma coluna separadora vazia oficial entre os dois sorteios.
            if (!header) continue;
            const normalized = header.toLocaleLowerCase('pt-BR');
            if (seenHeaders.has(normalized)) throw new Error(`[CsvLoader] Cabeçalho CSV duplicado: "${header}".`);
            seenHeaders.add(normalized);
        }
        const records: Array<Record<string, string>> = [];
        for (const item of nonEmpty.slice(1)) {
            const columns = parseLine(item.line, item.lineNumber);
            if (columns.length !== headers.length) {
                throw new Error(`[CsvLoader] Linha ${item.lineNumber}: ${headers.length} colunas esperadas, ${columns.length} recebidas.`);
            }
            records.push(Object.fromEntries(headers.map((header, index) => [header, columns[index]])));
        }
        if (!records.length) throw new Error('[CsvLoader] CSV não contém registros.');
        return { headers, records };
    }

    private static decodeCsv(lottery:string,bytes:Buffer):string {
        // O CSV histórico do Dia de Sorte contém cabeçalho Windows-1252; o parser
        // numérico valida os registros. Demais modalidades exigem UTF-8 íntegro.
        if(lottery==='timemania'||lottery==='diadesorte')return CsvLoader.decodeTimemaniaCsv(bytes);
        return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    }

    /**
     * Timemania é distribuída historicamente em UTF-8 ou Windows-1252.
     * Decodifica de forma fatal; nunca substitui bytes inválidos por U+FFFD.
     */
    static decodeTimemaniaCsv(bytes: Buffer): string {
        if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
            throw new Error('[CsvLoader] CSV da Timemania vazio ou não binário.');
        }
        try {
            return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch {
            try {
                return new TextDecoder('windows-1252', { fatal: true }).decode(bytes);
            } catch {
                throw new Error('[CsvLoader] Codificação do CSV da Timemania inválida; forneça UTF-8 ou Windows-1252 íntegro.');
            }
        }
    }

    /** Retorna o identificador canônico usado nos caminhos e no registro de pesos. */
    static normalizeLotteryType(lotteryType: string): string {
        if (typeof lotteryType !== 'string' || !lotteryType.trim()) {
            throw new Error('[CsvLoader] Identificador de loteria é obrigatório.');
        }

        const normalized = lotteryType
            .trim()
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[\s_-]/g, '');

        const aliases: Readonly<Record<string, string>> = {
            megasena: 'megasena',
            quina: 'quina',
            lotofacil: 'lotofacil',
            lotomania: 'lotomania',
            duplasena: 'duplasena',
            timemania: 'timemania',
            milionaria: 'milionaria',
            '+milionaria': 'milionaria',
            diadesorte: 'diadesorte',
            supersete: 'supersete',
            loteca: 'loteca'
        };

        const csvName = aliases[normalized];
        if (!csvName) {
            throw new Error(`[CsvLoader] Modalidade não suportada: "${lotteryType}".`);
        }

        return csvName;
    }

    /**
     * Identifica lacunas na numeração dos concursos sem inventar registros.
     * Dupla Sena possui duas linhas por concurso, por isso os IDs são deduplicados.
     * Lacuna de concurso não altera a elegibilidade temporal; é um alerta de qualidade.
     */
    static inspectContestSequence(contests: readonly number[]): LotteryDataQuality {
        if (!Array.isArray(contests)) throw new Error('[CsvLoader] Lista de concursos inválida para auditoria.');
        const unique = [...new Set(contests)].sort((a, b) => a - b);
        const ranges: ContestGapRange[] = [];
        for (let index = 1; index < unique.length; index += 1) {
            const previous = unique[index - 1];
            const current = unique[index];
            if (current > previous + 1) {
                ranges.push({ from: previous + 1, to: current - 1, missingCount: current - previous - 1 });
            }
        }
        const missingContestCount = ranges.reduce((sum, range) => sum + range.missingCount, 0);
        return {
            uniqueContests: unique.length,
            firstContest: unique[0] ?? null,
            lastContest: unique[unique.length - 1] ?? null,
            missingContestCount,
            missingContestRanges: ranges,
            status: missingContestCount > 0 ? 'gaps-detected' : 'complete-sequence'
        };
    }

    /** Valida os arrays básicos, o alinhamento e os campos mínimos de cada registro. */
    private static validateParsedDataset(
        lotteryType: string,
        parsed: ParsedLotteryDataset
    ): void {
        if (
            !parsed ||
            !Array.isArray(parsed.concursos) ||
            !Array.isArray(parsed.dados) ||
            !Array.isArray(parsed.datas) ||
            (parsed.dadosExtras !== undefined && !Array.isArray(parsed.dadosExtras))
        ) {
            throw new Error(`[CsvLoader] Estrutura retornada pelo parser é inválida para "${lotteryType}".`);
        }

        const contestsLength = parsed.concursos.length;
        const dataLength = parsed.dados.length;
        const datesLength = parsed.datas.length;
        const extrasLength = parsed.dadosExtras?.length ?? 0;

        if (contestsLength !== dataLength || dataLength !== datesLength) {
            throw new Error(
                `[CsvLoader] Dados desalinhados para "${lotteryType}": ` +
                `concursos=${contestsLength}, dados=${dataLength}, datas=${datesLength}.`
            );
        }

        if (dataLength === 0) {
            throw new Error(`[CsvLoader] O CSV de "${lotteryType}" não contém concursos.`);
        }

        if (extrasLength > 0 && extrasLength !== dataLength) {
            throw new Error(
                `[CsvLoader] Dados extras desalinhados para "${lotteryType}": ` +
                `dados=${dataLength}, dadosExtras=${extrasLength}.`
            );
        }

        for (let index = 0; index < dataLength; index += 1) {
            const contest = parsed.concursos[index];
            const numbers = parsed.dados[index];

            if (!Number.isInteger(contest) || contest <= 0) {
                throw new Error(`[CsvLoader] Número de concurso inválido no índice ${index}.`);
            }
            if (
                !Array.isArray(numbers) ||
                numbers.length === 0 ||
                numbers.some(number => !Number.isInteger(number) || number < 0)
            ) {
                throw new Error(`[CsvLoader] Números inválidos no índice ${index} de "${lotteryType}".`);
            }

            try {
                PeriodContext.parseDate(parsed.datas[index]);
            } catch (error) {
                throw new Error(
                    `[CsvLoader] Data inválida no índice ${index} de "${lotteryType}": ` +
                    `${error instanceof Error ? error.message : String(error)}`
                );
            }
        }
    }

    /** Aplica o período usando os mesmos índices para todos os arrays do dataset. */
    private static filterDataset(
        dataset: LotteryDataset,
        period: PeriodKey,
        referenceDate?: Date,
        enforceHistoryCoverage = true
    ): LotteryDataset {
        const context = PeriodContext.build(dataset.datas, period, referenceDate, enforceHistoryCoverage);
        const indexes = context.selectedIndexes;

        const filtered: LotteryDataset = {
            concursos: indexes.map(index => dataset.concursos[index]),
            dados: indexes.map(index => dataset.dados[index]),
            dadosExtras: dataset.dadosExtras.length > 0
                ? indexes.map(index => dataset.dadosExtras[index])
                : [],
            datas: indexes.map(index => dataset.datas[index]),
            totalDraws: indexes.length,
            sourceTotalDraws: dataset.sourceTotalDraws ?? dataset.totalDraws,
            sourceSha256: dataset.sourceSha256,
            period: context.period,
            referenceDate: context.referenceDate,
            periodContext: context,
            dataQuality: dataset.dataQuality ?? CsvLoader.inspectContestSequence(dataset.concursos)
        };

        return filtered;
    }
}
