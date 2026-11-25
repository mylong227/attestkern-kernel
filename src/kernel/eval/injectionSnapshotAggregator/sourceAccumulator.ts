
/** 单来源聚合累加器。 */
export interface SourceAccumulator {
  malicious: number;
  detected: number;
  benign: number;
  fp: number;
}
