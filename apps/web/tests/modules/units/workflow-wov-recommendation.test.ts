import {afterEach,expect,mock,test} from "bun:test";
import {createVendorRequestSchema} from "@smsystem/contracts/vendor";
import {createWorkflowJobForm,submitWorkflowJobCreate,submitWorkflowJobUpdate} from "@/modules/workflow-job/workflow-job-create";

const originalFetch=global.fetch;
afterEach(()=>{global.fetch=originalFetch;mock.restore();});

test("WOV recommendation creates and revises the same canonical request without requiring a vendor",async()=>{
 const sent:Array<Record<string,unknown>>=[];
 global.fetch=mock(async(_url,init)=>{sent.push(JSON.parse(String(init?.body)));return Response.json({success:true,message:"Saved",data:{wovId:"synthetic-wov",accTracking:"PENDING_ADV",status:"OPEN"}});});
 const context={carId:"synthetic-unit",panelId:7,panelName:"Synthetic panel",divisionId:"4"};
 const form={...createWorkflowJobForm(context,"WOV"),operationKey:"synthetic-wov-recommendation",expectedDocumentVersion:1,title:"Synthetic repair",qty:"1",uom:"pcs",vendorName:""};
 const references={divisions:[{value:"4",label:"Synthetic"}],sections:[],jobTypes:[]};
 expect((await submitWorkflowJobCreate({context,form,references})).success).toBe(true);
 expect((await submitWorkflowJobUpdate({id:"synthetic-wov",context,form,references})).success).toBe(true);
 expect(sent).toHaveLength(2);
 for(const payload of sent){expect(payload.vendorId).toBeNull();expect(payload.vendorName).toBeNull();expect(createVendorRequestSchema.safeParse(payload).success).toBe(true);}
 expect(sent[1].expectedVersion).toBe(1);
});

test("optional WOV vendor recommendation still validates known names and maximum length",()=>{
 const base={carId:"synthetic-unit"};
 expect(createVendorRequestSchema.parse(base).vendorName).toBeNull();
 expect(createVendorRequestSchema.parse({...base,vendorName:null}).vendorName).toBeNull();
 expect(createVendorRequestSchema.parse({...base,vendorName:"  Existing vendor  "}).vendorName).toBe("Existing vendor");
 expect(createVendorRequestSchema.safeParse({...base,vendorName:"x".repeat(256)}).success).toBe(false);
});
