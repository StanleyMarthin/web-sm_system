import {test,expect} from "bun:test";
import {doesNotThrow} from "node:assert/strict";
import {assertPreparedDataset} from "./prepare";

test("profiles refuse stale prepared fixtures and wrong dataset/target before creating HTTP actors or issuing commands",()=>{
 const current={serverUuid:"isolated-target",sourceHashes:{"application.ts":"current"},schemaContractHash:"contract",schemaHash:"selected-index-shape",migrations:[{version:"028",checksum:"current",status:"APPLIED"}]} as Parameters<typeof assertPreparedDataset>[2];
 const prepared={targetUuid:current.serverUuid,complete:true,seed:{dataset:"low"},identity:{...current,schemaHash:"constraint-index-shape"}} as Parameters<typeof assertPreparedDataset>[0];
 doesNotThrow(()=>assertPreparedDataset(prepared,"low",current));
 for(const changed of [{complete:false},{targetUuid:"main-development"},{seed:{dataset:"high"}}])expect(()=>assertPreparedDataset({...prepared,...changed} as typeof prepared,"low",current)).toThrow("PHASE4_PREPARED_DATASET_OR_TARGET_MISMATCH");
 for(const identity of [{...prepared.identity,sourceHashes:{"application.ts":"old"}},{...prepared.identity,schemaContractHash:"old"},{...prepared.identity,migrations:[]}])expect(()=>assertPreparedDataset({...prepared,identity},"low",current)).toThrow("PHASE4_PREPARED_SOURCE_OR_SCHEMA_CHANGED");
});
