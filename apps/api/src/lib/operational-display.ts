const displayFields = new Set([
  "name", "label", "title", "subtitle", "description", "jobdescription", "jobdesc", "jobname", "sectionname",
  "instruction", "instructions", "note", "notes", "dailynotes", "executionnote", "progressnotes", "validationnotes",
  "reason", "reasondetail", "revisionreason", "comment", "caption", "message", "body",
  "fullname", "employeename", "assignedusername", "unitname", "carname", "customername", "ownername",
  "panelname", "namepart", "partname", "itemname", "componentname", "divisionname", "teamname",
  "requestername", "suppliername", "vendorname", "assigneename", "reviewername", "inspectorname",
  "createdbyname", "updatedbyname", "submittedbyname", "approvedbyname", "keterangan", "temuanawal",
  "nama", "namaunit", "namapanel", "namapart", "namapersonil", "displayname", "displaytext", "statuslabel",
  "actorname", "actualname", "aliasname", "approvalstagelabel", "closereason", "countdownname", "estimatedbyname",
  "parentname", "rejectreason", "rejectionreason", "requestedbyname", "reworkassignedname",
  "acckdname", "activejobname", "actualmonitoringnote", "actualnote", "actualqcnote", "actualvalidationnote",
  "advisorname", "approvalnote", "assignedtoname", "assignmentreason", "bottleneckdivisionname", "brandname",
  "cancelreason", "cancelledbyname", "canonicalitemname", "carriername", "contactname", "countdownjobname",
  "countedbyname", "currentdivisionname", "dayname", "discrepancynotes", "divisionnamesnapshot", "divisionparentname",
  "draftpanelcustomnote", "focusreason", "fromdivisionname", "headprojectname", "huntingnotes", "instructiontext",
  "issuenote", "jobnamesnapshot", "jobtypename", "kdname", "kpname", "latestinspectionnotes", "latestvendorname",
  "locationlabel", "locationname", "lockeddivisionname", "masterjobname", "materialname", "materialnote", "materials",
  "membername", "operatorname", "panelcustomnote", "panellabel", "panelpartname", "panelsectionname", "picname",
  "picnamesnapshot", "picwarehousename", "qcnotes", "qtylabel", "releasedbyname", "reportedbyname", "resolutionnotes",
  "reworkassignedusername", "reworkdescription", "scopedescription", "scopenote", "sourceunitname", "sparepartname",
  "takenbyname", "todivisionname", "unitnamesnapshot", "uploadedbyname", "vehiclenotes", "warehousename", "workstatuslabel",
]);
const protectedFields = new Set([
  "role", "roles", "roleprofile", "permissions", "approvalpolicy", "metadata", "raw", "source", "schema", "headers",
]);
const protectedText = /((?:https?:\/\/|data:|mailto:|file:\/\/)[^\s<>"']+|\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?\b|(?<![\w:])\/(?:[^\s<>"'\/]+\/)+[^\s<>"']+|\b[A-Z]:\\[^\s<>"']+)/giu;
const fieldName = (value: string) => value.replace(/[_-]/gu, "").toLowerCase();

function uppercaseText(value: string): string {
  if (/^\s*[\[{]/u.test(value)) {
    try {
      if (typeof JSON.parse(value) === "object") return value;
    } catch { /* Plain text may begin with a bracket. */ }
  }
  return value.split(protectedText).map((text, index) => index % 2 ? text : text.toUpperCase()).join("");
}

export function uppercaseOperationalData<T>(value: T): T {
  function visit(item: unknown, field = "", root = false): unknown {
    const key = fieldName(field);
    if (protectedFields.has(key)) return item;
    if (typeof item === "string") return displayFields.has(key) ? uppercaseText(item) : item;
    if (Array.isArray(item)) return item.map((entry) => visit(entry, field));
    if (item !== null && typeof item === "object" && (Object.getPrototypeOf(item) === Object.prototype || Object.getPrototypeOf(item) === null)) {
      return Object.fromEntries(Object.entries(item).map(([name, entry]) => [name, root && name === "message" ? entry : visit(entry, name)]));
    }
    return item;
  }
  return visit(value, "", true) as T;
}
