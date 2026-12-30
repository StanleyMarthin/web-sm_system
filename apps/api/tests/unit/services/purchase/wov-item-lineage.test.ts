import {expect,test} from "bun:test";
import {createVendorRequestSchema,vendorDetailItemSchema} from "@smsystem/contracts/vendor";
import {lockPurchaseApprovalDocument} from "@/services/purchase/purchase-approval";
import {documentHash} from "@/services/transactions/business-transaction";
import {readFile} from "node:fs/promises";
import {parseMigration} from "../../../../../../tools/schema/runner";

test("WOV item context preserves separate panel/Countdown identities and omits absent legacy context",()=>{
 const input=createVendorRequestSchema.parse({carId:"car",items:[{itemName:"Repair first",quantity:1,uom:"pcs",masterPanelId:11,countdownId:"job-a"},{itemName:"Repair second",quantity:2,uom:"pcs",masterPanelId:12,countdownId:"job-b"}]});
 expect(input.items[0]).toMatchObject({masterPanelId:11,countdownId:"job-a"});
 expect(input.items[1]).toMatchObject({masterPanelId:12,countdownId:"job-b"});
 const legacy=createVendorRequestSchema.parse({carId:"car",items:[{itemName:"Legacy repair",quantity:1,uom:"pcs"}]}).items[0]!;
 expect(Object.hasOwn(legacy,"masterPanelId")).toBe(false);expect(Object.hasOwn(legacy,"countdownId")).toBe(false);
 expect(vendorDetailItemSchema.parse({detailId:"line",masterItemId:null,itemName:"Repair",quantity:1,uom:"pcs",masterPanelId:11,countdownId:"job-a",panelName:"Panel A",countdownJobName:"Repair A"})).toMatchObject({masterPanelId:11,countdownId:"job-a",panelName:"Panel A",countdownJobName:"Repair A"});
 for(const patch of [{masterPanelId:0},{masterPanelId:1.5},{countdownId:""},{countdownId:"x".repeat(37)}])expect(createVendorRequestSchema.safeParse({carId:"car",items:[{...legacy,...patch}]}).success).toBe(false);
});

test("WOV approval binds non-null item context while preserving historical null-field hashes",async()=>{
 const header={id:"wov",car_id:"car",master_panel_id:null,core_id:null,pr_id:null,requested_by:"maker",division_name:"Workshop",vendor_id:null,vendor_name:"",pic_vendor:null,target_date_return:null,remarks:null,submitted_by:null,submitted_at:null,request_division_id:1,document_version:1};
 const line={id:"line",item_id:null,item_name:"Repair",qty:"1.000000",uom:"pcs"};
 const locked=async(item:object)=>lockPurchaseApprovalDocument({query:async(sql:string)=>[sql.includes("vnd_wo_vendor_items")?[item]:[header]]} as never,{CORE_DB_NAME:"sms_db",PURCHASE_DB_NAME:"sms_purchase"},{subjectType:"WOV",subjectId:"wov"});
 const legacy=await locked(line),nullable=await locked({...line,master_panel_id:null,countdown_id:null});
 expect(documentHash(legacy.document)).toBe(documentHash(nullable.document));
 const scoped=await locked({...line,master_panel_id:11,countdown_id:"job-a"});
 expect(documentHash(scoped.document)).not.toBe(documentHash(legacy.document));
 expect((scoped.document as {items:object[]}).items[0]).toMatchObject({master_panel_id:"11",countdown_id:"job-a"});
 const changed=await locked({...line,master_panel_id:12,countdown_id:"job-b"});
 expect(documentHash(changed.document)).not.toBe(documentHash(scoped.document));
 const facts=await locked({...line,goods_condition_out:"Housing retak",estimated_cost:"12.500001"});
 expect(documentHash(facts.document)).not.toBe(documentHash(legacy.document));
 expect((facts.document as {items:object[]}).items[0]).toMatchObject({goods_condition_out:"Housing retak",estimated_cost:"12.500001"});
 const nullFacts=await locked({...line,goods_condition_out:null,estimated_cost:null});
 expect(documentHash(nullFacts.document)).toBe(documentHash(legacy.document));
});

test("WOV canonical detail retains each condition and exact estimated cost rather than cloning the header",()=>{
 const first=vendorDetailItemSchema.parse({detailId:"first",masterItemId:null,itemName:"Repair first",quantity:1,uom:"pcs",goodsConditionOut:"Housing retak",estimatedCost:"12.500001"});
 const second=vendorDetailItemSchema.parse({detailId:"second",masterItemId:null,itemName:"Repair second",quantity:1,uom:"pcs",goodsConditionOut:"Seal bocor",estimatedCost:"0.000000"});
 expect(first).toMatchObject({goodsConditionOut:"Housing retak",estimatedCost:"12.500001"});
 expect(second).toMatchObject({goodsConditionOut:"Seal bocor",estimatedCost:"0.000000"});
});

test("WOV047 adds nullable item parents and facts with restrictive references without rewriting history",async()=>{
 const source=await readFile(new URL("../../../../db/migrations/20261127_047_wov_item_lineage.sql",import.meta.url),"utf8");
 const migration=parseMigration("20261127_047_wov_item_lineage.sql",source);
 expect(migration.steps.length).toBe(4);
 expect(migration.steps[0]!.sql).toContain("ON DELETE RESTRICT ON UPDATE RESTRICT");
 expect(migration.steps[1]!.sql).toContain("countdown_id VARCHAR(36) NULL");
 expect(migration.steps[2]!.sql).toContain("goods_condition_out VARCHAR(1000) NULL");
 expect(migration.steps[3]!.sql).toContain("estimated_cost DECIMAL(19,6) NULL");
 expect(/(?:^|\n)\s*(UPDATE|INSERT|DELETE|DROP)\s+/iu.test(source)).toBe(false);
});
