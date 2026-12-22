/**
 * Moduł ręcznego mapowania pliku – publiczne wejście. Reszta aplikacji importuje wyłącznie stąd.
 * Opis podpięcia: README.md w tym katalogu.
 */
export { ManualMapping, type ManualMappingProps } from './ManualMapping'
export { canRead, readTable, type Table, type XlsxReader } from './read'
export { validate, templateFile, toTemplateCsv, suggestMapping, mappingProblems, type Mapping, type Validation } from './convert'
export { schemaReport, issueUrl, issuesBase } from './share'

/** Czy po nieudanym imporcie tego pliku warto zaproponować ręczne mapowanie (plik tabelaryczny, który moduł umie odczytać). */
export { canRead as canOfferMapping } from './read'
