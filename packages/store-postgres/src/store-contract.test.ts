import { defineStoreContractSuite } from "@maket/store-contract-suite";
import { postgresContractFactory } from "./postgres-contract-factory.js";

defineStoreContractSuite(postgresContractFactory());
