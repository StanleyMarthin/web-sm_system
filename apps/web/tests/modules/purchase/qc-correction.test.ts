import {expect,test} from "bun:test";
import {purchaseQcCorrectionValues,purchaseRiskDescriptions} from "@/modules/purchase/presentation";
import {purchaseActions,buildPurchaseCommand} from "@/modules/purchase/command-form";

const row={id:"qc-history",inspectionId:"qc-inspection",inspectorId:"first-inspector",sourceVersion:4,status:"CURRENT",item:"Barang sintetis",acceptedQty:"999999999999.123456",rejectedQty:"0.000001"};
const permissions=["QC_SUBMIT","QC_VALIDATE"];

test("QC correction reuses canonical history identity and server version without losing quantity precision",()=>{
 const values=purchaseQcCorrectionValues(row,"independent-checker",permissions)!;
 expect(values).toEqual({inspectionId:"qc-inspection",expectedVersion:"4",acceptedQty:"999999999999.123456",rejectedQty:"0.000001",inspectionLabel:"Barang sintetis"});
 for(const type of ["receipt.correct-inspection","wov.correct-inspection"] as const){
  const action=purchaseActions.find(action=>action.type===type)!;
  expect(action.permission).toBe("QC_VALIDATE");
  expect(buildPurchaseCommand(action,{...values,reason:"Hasil pemeriksaan perlu dikoreksi."},[],{operationKey:"qc-operation",businessEventKey:"qc-business-event"})).toEqual({type,operationKey:"qc-operation",businessEventKey:"qc-business-event",inspectionId:"qc-inspection",expectedVersion:4,acceptedQty:row.acceptedQty,rejectedQty:row.rejectedQty,reason:"Hasil pemeriksaan perlu dikoreksi."});
  expect(purchaseRiskDescriptions[type]).toContain("tetap tercatat");
 }
});

test("QC correction is unavailable for self-checking, obsolete inspection, missing permissions or invalid source version",()=>{
 expect(purchaseQcCorrectionValues(row,"first-inspector",permissions)).toBeNull();
 expect(purchaseQcCorrectionValues({...row,status:"SUPERSEDED"},"checker",permissions)).toBeNull();
 expect(purchaseQcCorrectionValues({...row,inspectionId:undefined},"checker",permissions)).toBeNull();
 for(const version of [null,0,-1,1.5,Number.MAX_SAFE_INTEGER+1])expect(purchaseQcCorrectionValues({...row,sourceVersion:version},"checker",permissions)).toBeNull();
 for(const scope of [[],["QC_SUBMIT"],["QC_VALIDATE"]])expect(purchaseQcCorrectionValues(row,"checker",scope)).toBeNull();
});
