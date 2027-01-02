# Test plan for the apps customers use

Automated tests call the tools directly. This plan checks what a customer sees in a real app. Claude is the only app we test.

**Before a release, on staging:** the 30 prompts in `evals/prompts-by-hand.md` cover 18 of the 26 tools and all four views. The results are in `evals/results/`.

**After the first release, on production:** the short list below, as Retailer, in one chat. It covers the other 8 tools and looks at each view once. It saves a few things in a test company, so don't run it in a real customer's company.

## Connect

- [ ] The connector connects, and the sign-in page shows the address of production
- [ ] An account from staging does not work here: "Sign in" with it is refused

## The four views

- [ ] `Show me our last 10 orders.` The orders table opens
- [ ] `How did our sales develop month by month from January to June 2026?` The chart opens and shows PKR 649,000
- [ ] `Open the order form.` The form opens. Don't save
- [ ] `Make a sales report for July 2025 to June 2026.`, then `Is my sales report ready yet?` The report view opens

## The tools that the 30 prompts don't cover

- [ ] `Which company am I working in?` (list_my_companies)
- [ ] `Which tables does our sales database have?` (describe_schema)
- [ ] `Approve and publish that sales report.` It asks first. Confirm (approve_report)
- [ ] `Start an order for Lahore Traders with 2 Green Tea 25 bags.`, then `Submit it.` It asks first. Confirm (submit_draft)
- [ ] `Put into our company playbook that our monthly sales target is 200,000 rupees.` (update_company_playbook)
- [ ] `Add a policy document "Opening hours": 1. We are open from 9 to 18.` (add_policy_document)
- [ ] `Invite guest@example.com to our company as a member.` It asks first. Confirm. No email is sent (invite_member)
- [ ] `Remove guest@example.com from our company.` It is refused, because this person never joined (remove_member)

## Results

| Date | Environment | App | Result | Notes |
| --- | --- | --- | --- | --- |
| 2027-01-01 | Staging, `dac305f` | Claude | 30 of 30 prompts, 4 of 4 views | Two prompts at the second try |
| 2027-01-02 | Production, `11a292e` | Claude | All 14 prompts called the expected tool | Read from the audit log. The tools that change something asked first. Removing the guest was refused, as expected. Adan reported nothing wrong. Whether a staging account is refused was not noted |
