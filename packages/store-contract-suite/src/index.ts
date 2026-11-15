// ============================================================
// @maket/store-contract-suite — the cases every Store adapter passes,
// declared once and run by each adapter with its own factory.
// ============================================================

export {
	type ContractCase,
	crossingTimeoutMs,
	type StoreContractFactory,
	type StoreSubject,
} from "./subject.js";
export {
	coveredStoreMethods,
	defineStoreContractSuite,
	storeContractCases,
} from "./suite.js";
