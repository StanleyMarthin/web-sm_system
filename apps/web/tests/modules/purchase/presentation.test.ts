import { expect,test } from "bun:test";
import { canCompletePriceCheck,canCompleteHunting,formatPurchaseDecimal,formatPurchaseDate,purchaseStatusLabel,purchaseInitialValues } from "@/modules/purchase/presentation";
import { purchaseActions,buildPurchaseCommand } from "@/modules/purchase/command-form";
import type { PurchaseWorkspace } from "@smsystem/contracts/purchase";
import type {PurchaseRow} from "@smsystem/contracts/purchase";

test("Purchase quantities are readable without losing decimal precision",()=>{
 expect(formatPurchaseDecimal("10.000000")).toBe("10");
 expect(formatPurchaseDecimal("999999999999.123456")).toBe("999.999.999.999,123456");
 expect(formatPurchaseDecimal("1000.000000000000")).toBe("1.000");
 expect(formatPurchaseDecimal(null)).toBe("-");
});
test("Purchase dates and statuses describe actual business state",()=>{
 expect(formatPurchaseDate("2026-11-28T03:01:21.000Z")).toContain("28 Nov 2026");
 expect(purchaseStatusLabel("IN_TRANSIT")).toBe("Dalam pengiriman");
 expect(purchaseStatusLabel("DRAFT")).toBe("Draft");
});
test("Selecting an order supplies its version without asking users to type technical identity",()=>{
 const references={orders:[{id:"po-id",version:3,pendingRevisionId:"revision-id"}],approvalResults:[{id:"approval-id",subjectType:"PO_REVISION",subjectId:"revision-id",version:3}]} as unknown as PurchaseWorkspace["references"];
 const action=purchaseActions.find(action=>action.type==="order.release")!;
 expect(purchaseInitialValues(action,references,{id:"po-id",number:"PO-03"} as never)).toMatchObject({poId:"po-id",expectedVersion:"3",approvalResultId:"approval-id"});
});

test("price-check closure remains actionable outside the cached references and only after Purchase reception",()=>{
 const references={requestItems:[]} as unknown as PurchaseWorkspace["references"];
 const row={id:"outside-reference-cap",intent:"PRICE_CHECK",receivedBy:"purchase-head",status:"HUNTING",version:7} as PurchaseRow;
 expect(canCompletePriceCheck(row,references)).toBe(true);
 expect(canCompletePriceCheck({...row,receivedBy:null},references)).toBe(false);
 expect(canCompletePriceCheck({...row,intent:"PURCHASE"},references)).toBe(false);
 expect(canCompletePriceCheck({...row,status:"COMPLETED"},references)).toBe(false);
 expect(purchaseInitialValues(purchaseActions.find(action=>action.type==="request.complete-price-check")!,references,row)).toMatchObject({prItemId:row.id,expectedVersion:"7"});
});

test("Hunting completion uses actual intent and remainder cancellation retains exact quantity and processing identity",()=>{
 const references={requestItems:[]} as unknown as PurchaseWorkspace["references"];
 const row={id:"canonical-line",intent:"HUNTING",receivedBy:"purchase-head",status:"HUNTING",version:7,processingVersion:3,originalQuantity:"999999999999.123456",cancelledQuantity:"0.000001",remainingQuantity:"4.123456"} as PurchaseRow;
 expect(canCompleteHunting(row,references)).toBe(true);
 expect(canCompleteHunting({...row,intent:"PURCHASE"},references)).toBe(false);
 expect(canCompleteHunting({...row,receivedBy:null},references)).toBe(false);
 expect(canCompleteHunting({...row,status:"COMPLETED"},references)).toBe(false);
 expect(canCompletePriceCheck(row,references)).toBe(false);
 const action=purchaseActions.find(action=>action.type==="request.cancel-remainder")!;
 const values=purchaseInitialValues(action,references,row);
 expect(values).toMatchObject({prItemId:row.id,expectedVersion:"7",expectedProcessingVersion:"3",quantity:"4.123456"});
 expect(buildPurchaseCommand(action,{...values,reason:"Sisa tidak diperlukan."},[],{operationKey:"synthetic-remainder",businessEventKey:"synthetic-remainder-event"})).toMatchObject({type:"request.cancel-remainder",prItemId:row.id,expectedVersion:7,expectedProcessingVersion:3,quantity:"4.123456",reason:"Sisa tidak diperlukan."});
});

test("internal assignment history retains the canonical WOV or PR target for reassignment",()=>{
 const references={wov:[]} as unknown as PurchaseWorkspace["references"];
 const action=purchaseActions.find(action=>action.type==="assignment.set")!;
 expect(purchaseInitialValues(action,references,{id:"history-row",subjectType:"WOV",subjectId:"canonical-wov"} as PurchaseRow)).toMatchObject({assignmentSubjectType:"WOV",wovId:"canonical-wov"});
 expect(purchaseInitialValues(action,references,{id:"history-row",subjectType:"PR",subjectId:"canonical-pr",requestItemId:"canonical-item"} as PurchaseRow)).toMatchObject({assignmentSubjectType:"PR",prItemId:"canonical-item"});
});
