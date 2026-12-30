import { ProtocolError, ProtocolErrorCode, type ServerContext } from "@modelcontextprotocol/server";

// What an APP may do for a person. The person's own role is a separate check, read from the sign-in
// database (tenant.ts). Both must agree: an admin who connects an app for reading only has an app
// that can only read, and a member who gives an app the admin permission still isn't an admin.

export const READ = "sales:read";
export const WRITE = "sales:write";
export const ADMIN = "company:admin";
export const APP_SCOPES = [READ, WRITE, ADMIN] as const;
export type AppScope = (typeof APP_SCOPES)[number];

// Every tool must be here: guardTools (guard.ts) refuses to register one that isn't.
// Every request needs sales:read already (index.ts).
export const TOOL_SCOPES: Record<string, AppScope> = {
  describe_schema: READ, list_orders: READ, get_sales_summary: READ, open_order_form: READ, answer_business_question: READ,
  compare_designs: READ, view_draft: READ, get_import_status: READ, get_report_status: READ, list_recent_events: READ,
  list_my_companies: READ, get_company_settings: READ, search_sales_policy: READ, find_products: READ,

  create_order: WRITE, add_to_draft: WRITE, clear_draft: WRITE, submit_draft: WRITE, start_sales_report: WRITE, generate_sales_report: WRITE,

  bulk_import_orders: ADMIN, approve_report: ADMIN, update_company_settings: ADMIN, update_company_playbook: ADMIN,
  list_company_members: ADMIN, invite_member: ADMIN, remove_member: ADMIN, add_policy_document: ADMIN,
};

// Methods that aren't tools and change something. events/subscribe sends company data to an address.
export const METHOD_SCOPES: Record<string, AppScope> = { "tasks/update": WRITE, "tasks/cancel": WRITE, "events/subscribe": WRITE };

// The first line of those methods. index.ts already answers 403 by the Mcp-Method header, but an
// older app sends no such header, so the rule is checked here as well.
export function needScope(request: ServerContext, method: keyof typeof METHOD_SCOPES): void {
  const scope = METHOD_SCOPES[method]!;
  if (!request.http?.authInfo?.scopes.includes(scope)) {
    throw new ProtocolError(ProtocolErrorCode.InvalidRequest, `Forbidden: this app has no permission ${scope}. Connect it again and allow it.`);
  }
}
