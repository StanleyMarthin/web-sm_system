import { randomUUID } from "node:crypto";
import { expect,test } from "bun:test";
import type { Pool,RowDataPacket } from "mysql2/promise";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createWarehouseFixture,commandIdentity as keys } from "../../../../tools/acceptance/warehouse-fixture";
import { executeInventory } from "../../../../tools/acceptance/inventory-fixture";
const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const rows=async(pool:Pool,sql:string,values:unknown[]=[])=>(await pool.query<RowDataPacket[]>(sql,values))[0];

async function fixture(pool:Pool,redis:Parameters<typeof createWarehouseFixture>[1]){
  const f=await createWarehouseFixture(pool,redis),request=await f.createRequest("5"),alternative=randomUUID();
  await f.approve(request.id);
  await pool.execute("INSERT INTO sms_warehouse.wh_item_master(id,item_code,item_name,item_category,uom,is_active,tracking_policy,qc_required) VALUES (?,?,'Synthetic approved substitute','SPARE_PART','pcs',1,'QUANTITY',0)",[alternative,`ALT-${alternative}`]);
  const posting=await executeInventory(pool,{businessEventKey:randomUUID(),movementType:"OPENING_BALANCE",items:[{itemId:alternative,quantity:"10",destination:f.inventory.first}]});
  const fulfill={action:"FULFILL",requestItemId:request.itemId,expectedVersion:1,sourceBalanceId:posting.items[0].destinationBalanceId!,quantity:"2",destination:f.inventory.second};
  const propose=()=>f.service.execute({...keys(),action:"PROPOSE_SUBSTITUTION",requestItemId:request.itemId,expectedVersion:1,alternativeItemId:alternative,quantity:"3",notes:"Synthetic equivalent requester decision"},f.checker);
  return{...f,request,alternative,fulfill,propose};
}

actual("AC-16: requester approval binds alternative, quantity and original demand; retry never duplicates",async()=>{
  await withVerifiedServices(async({pool,redis})=>{
    const f=await fixture(pool,redis),proposal=await f.propose();
    await expect(f.service.execute({...keys(),...f.fulfill},f.checker)).rejects.toThrow("INVENTORY_SUBSTITUTION_APPROVAL_REQUIRED");
    await expect(f.service.execute({...keys(),...f.fulfill,substitutionApprovalId:proposal.id},f.checker)).rejects.toThrow("INVENTORY_SUBSTITUTION_APPROVAL_REQUIRED");
    await expect(f.service.execute({...keys(),action:"DECIDE_SUBSTITUTION",substitutionApprovalId:proposal.id,expectedVersion:1,decision:"APPROVED"},f.checker)).rejects.toThrow("INVENTORY_SUBSTITUTION_REQUESTER_REQUIRED");
    const decision={...keys(),action:"DECIDE_SUBSTITUTION",substitutionApprovalId:proposal.id,expectedVersion:1,decision:"APPROVED"};
    await f.service.execute(decision,f.maker);await f.service.execute(decision,f.maker);
    const command={...keys(),...f.fulfill,substitutionApprovalId:proposal.id};
    const issued=await f.service.execute(command,f.checker);expect(await f.service.execute(command,f.checker)).toEqual(issued);
    await expect(f.service.execute({...keys(),...f.fulfill,substitutionApprovalId:proposal.id},f.checker)).rejects.toThrow("INVENTORY_SUBSTITUTION_QUANTITY_EXCEEDED");
    const history=(await rows(pool,"SELECT i.item_id,i.substitution_approval_id,r.item_id requested_item_id FROM sms_warehouse.wh_inventory_movement_items i JOIN sms_warehouse.wh_transaction_items r ON r.id=i.transaction_item_id WHERE i.movement_id=?",[issued.movementId]))[0];
    expect(history.item_id).toBe(f.alternative);expect(history.requested_item_id).toBe(f.inventory.itemId);expect(history.substitution_approval_id).toBe(proposal.id);
    await expect(f.service.execute({...keys(),action:"REVERSE",movementId:issued.movementId,reason:"Synthetic correction requires source coordination"},{...f.checker,permissions:[...f.checker.permissions,"INVENTORY_ADJUST"]})).rejects.toThrow("INVENTORY_SOURCE_REVERSAL_COORDINATION_REQUIRED");
    expect((await rows(pool,"SELECT item_id,fulfilled_qty FROM sms_warehouse.wh_transaction_items WHERE id=?",[f.request.itemId]))[0].item_id).toBe(f.inventory.itemId);
  });
});

actual("AC-16: rejection, changed document and concurrent partial issues cannot bypass requester consent",async()=>{
  await withVerifiedServices(async({pool,redis})=>{
    const f=await fixture(pool,redis),rejected=await f.propose();
    await f.service.execute({...keys(),action:"DECIDE_SUBSTITUTION",substitutionApprovalId:rejected.id,expectedVersion:1,decision:"REJECTED"},f.maker);
    await expect(f.service.execute({...keys(),...f.fulfill,substitutionApprovalId:rejected.id},f.checker)).rejects.toThrow("INVENTORY_SUBSTITUTION_APPROVAL_REQUIRED");
    const proposal=await f.propose();
    await f.service.execute({...keys(),action:"DECIDE_SUBSTITUTION",substitutionApprovalId:proposal.id,expectedVersion:1,decision:"APPROVED"},f.maker);
    const attempts=await Promise.allSettled([1,2].map(()=>f.service.execute({...keys(),...f.fulfill,substitutionApprovalId:proposal.id},f.checker)));
    expect(attempts.filter(result=>result.status==="fulfilled")).toHaveLength(1);
    expect(attempts.filter(result=>result.status==="rejected")).toHaveLength(1);
    const stale=await f.propose();
    await f.service.execute({...keys(),action:"REVISE_REQUEST",requestItemId:f.request.itemId,expectedVersion:1,quantity:"4",reason:"Synthetic revision invalidates prior consent"},f.maker);
    await expect(f.service.execute({...keys(),action:"DECIDE_SUBSTITUTION",substitutionApprovalId:stale.id,expectedVersion:1,decision:"APPROVED"},f.maker)).rejects.toThrow("INVENTORY_SUBSTITUTION_DOCUMENT_CHANGED");
  });
});
