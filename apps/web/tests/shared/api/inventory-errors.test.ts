import { afterEach,expect,mock,test } from "bun:test";
import { executeInventoryCommand,InventoryRequestError } from "@/shared/api/warehouse/inventory";

const originalFetch=global.fetch;
afterEach(()=>{global.fetch=originalFetch;mock.restore();});
const command={operationKey:"synthetic-operation",businessEventKey:"synthetic-business",action:"RELEASE_RESERVATION",reservationId:"synthetic-reservation"} as const;
test("canonical Warehouse conflicts explain recovery while retaining the actual response code",async()=>{
 for(const [code,hint] of [
  ["INVENTORY_DOCUMENT_CHANGED","muat ulang"],
  ["INVENTORY_UOM_DEFINITION_IMMUTABLE","dimensi"],
  ["INVENTORY_UOM_NOT_CONFIGURED","satuan dasar"],
  ["INVENTORY_UOM_FRACTION_FORBIDDEN","jumlah bulat"],
  ["INVENTORY_HANDOVER_REQUIRED","serah terima"],
  ["INVENTORY_PURCHASE_COMMAND_REQUIRED","menu purchase"],
  ["INVENTORY_HANDOVER_DESTINATION_INVALID","muat ulang"],
  ["INVENTORY_REPLACEMENT_CLOSED","status"],
  ["INVENTORY_REPLACEMENT_MOVEMENT_NOT_FOUND","bukti"],
  ["INVENTORY_REPLACEMENT_QUANTITY_EXCEEDED","jumlah"],
  ["INVENTORY_POSITIVE_QUANTITY_REQUIRED","wadah kosong"],
  ["INVENTORY_RETURN_EXCEEDED","sisa pinjaman"],
  ["INVENTORY_CUSTOMER_OWNER_MISMATCH","pelanggan"],
  ["INVENTORY_REQUEST_UNIT_MISMATCH","unit"],
  ["INVENTORY_LOAN_DEADLINE_REQUIRED","deadline"],
  ["INVENTORY_MATERIAL_QUANTITY_EXCEEDED","sisa bahan"],
  ["INVENTORY_LOAN_CUSTODY_MISMATCH","penanggung jawab"],
  ["INVENTORY_IDENTITY_CANNOT_SPLIT","utuh"],
  ["INVENTORY_ASSEMBLY_INCOMPLETE","komponen"],
  ["INVENTORY_LATE_POSTING_REQUIRES_RECONCILIATION","opname"],
 ] as const){
  global.fetch=mock(async()=>Response.json({success:false,errorCode:code,message:code},{status:409}));
  try{await executeInventoryCommand(command);throw new Error("Expected rejection");}
  catch(cause){expect(cause).toBeInstanceOf(InventoryRequestError);expect((cause as InventoryRequestError).code).toBe(code);expect((cause as InventoryRequestError).status).toBe(409);expect((cause as Error).message.toLocaleLowerCase("id-ID")).toContain(hint);expect((cause as Error).message).not.toContain(code);}
 }
});

test("uncertain Warehouse responses keep retry identity and distinguish definitive conflicts",async()=>{
 for(const status of [200,408,503]){
  const requests:string[]=[];global.fetch=mock(async(_input,init)=>{requests.push(String(init?.body));return status===200?new Response("not-json",{status}):Response.json({success:false},{status});});
  for(let attempt=0;attempt<2;attempt++)try{await executeInventoryCommand(command);throw new Error("Expected uncertain result");}catch(error){expect(error).toBeInstanceOf(InventoryRequestError);expect((error as InventoryRequestError).resultUncertain).toBe(true);}
  expect(requests[0]).toBe(requests[1]);
 }
 global.fetch=mock(async()=>Response.json({success:false,errorCode:"INVENTORY_DOCUMENT_CHANGED"},{status:409}));
 try{await executeInventoryCommand(command);throw new Error("Expected definitive conflict");}catch(error){expect((error as InventoryRequestError).resultUncertain).toBe(false);}
});
