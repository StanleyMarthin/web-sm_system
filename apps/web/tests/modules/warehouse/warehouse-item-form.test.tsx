import {expect,test} from "bun:test";
import {renderToStaticMarkup} from "react-dom/server";
import {WarehouseItemForm} from "@/modules/warehouse/components/forms/warehouse-item-form";

test("existing item form renders separate bounded brand, specification and description fields",()=>{
 const html=renderToStaticMarkup(<WarehouseItemForm initialValues={{itemId:"synthetic-item",itemName:"Synthetic bearing",itemCategory:"SPARE_PART",isActive:true,trackingPolicy:"QUANTITY",qcRequired:false,returnRequired:false,brandName:"Synthetic brand",specification:"20 x 47 mm",description:"Separate storage note"}} isPending={false} onSubmit={()=>{}}/>);
 expect(html).toContain('name="brandName"');expect(html).toContain('Merek (jika ada)');
 expect(html).toContain('name="specification"');expect(html).toContain('Spesifikasi (jika ada)');
 expect(html).toContain('name="description"');expect(html).toContain('maxLength="100"');expect(html).toContain('maxLength="4000"');
});
