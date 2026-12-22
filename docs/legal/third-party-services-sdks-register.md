# AVIATOR
# THIRD-PARTY SERVICES & SDK DISCLOSURE REGISTER

**Document Type:** Third-Party Services and Software Development Kit Register  
**Version:** 1.0 — Draft  
**Application:** NeonVegas  
**Jurisdiction:** India, subject to legal review  
**Effective Date:** [Insert Date]  
**Operator:** [Insert Legal Entity Name]

## 1. PURPOSE

This register identifies and documents external services, software development kits (SDKs), APIs, libraries, and other third-party technologies integrated into the NeonVegas application.

Its purpose is to maintain transparency regarding external dependencies, data sharing, security responsibilities, and applicable privacy disclosures.

## 2. SCOPE

This register covers third-party technologies used in:

- Android application functionality.
- Backend infrastructure.
- Cloud hosting.
- Database services.
- Authentication.
- Analytics.
- Advertising.
- Crash reporting.
- Push notifications.
- Payment processing, if applicable.
- Customer support.
- Other external integrations.

## 3. THIRD-PARTY SERVICE REGISTER

Every external service must be recorded before production use.

| Field | Required Information |
|---|---|
| Provider Name | Legal or commercial provider name |
| Service Name | Product or service integrated |
| Purpose | Reason for integration |
| Application Component | Frontend, backend, or infrastructure |
| Data Collected | Information accessed or collected |
| Data Shared | Information transmitted to provider |
| Storage Location | Known storage region |
| Privacy Policy | Official policy reference |
| Security Review | Pending / Complete |
| Legal Review | Pending / Complete |
| Integration Status | Planned / Active / Removed |

## 4. SERVICE CATEGORIES

The development team must review the following categories.

**A. Cloud Hosting and Infrastructure**

Record providers responsible for hosting servers, storing information, and supporting application availability.

**B. Authentication Services**

Record providers responsible for login, identity verification, account management, or authentication.

**C. Analytics Services**

Record services that measure application usage, user interactions, or performance.

**D. Advertising Services**

If advertising is enabled, record providers that deliver advertisements, measure advertising performance, or support advertising-related data processing.

**E. Crash Reporting and Monitoring**

Record services that collect crash reports, diagnostic information, and performance data.

**F. Push Notification Services**

Record services used to deliver notifications to user devices.

**G. Payment Services**

If payments are supported, record the payment providers and the information shared with them.

**H. Communication and Support Services**

Record services used for customer support, email communication, messaging, or complaint management.

## 5. DATA DISCLOSURE REVIEW

For every third-party service, the operator must identify:

- What information the service receives.
- Why the information is required.
- Whether the provider stores the information.
- Whether the provider shares information with other parties.
- Whether information is transferred outside India.
- Applicable retention arrangements.
- Whether consent or another legal basis is required.

The Privacy Policy must accurately describe relevant third-party data processing.

## 6. SDK PERMISSION REVIEW

Each Android SDK must be assessed for:

- Requested permissions.
- Access to device information.
- Access to network information.
- Collection of diagnostic information.
- Collection of identifiers.
- Background processing.
- Data transmission.
- Security implications.

The development team must not assume that an SDK is privacy-neutral simply because it is widely used.

## 7. CONTRACTUAL AND LEGAL REVIEW

Before production integration, review:

- Provider terms of service.
- Provider privacy policy.
- Data processing agreements, where applicable.
- Security commitments.
- Data retention terms.
- Data deletion arrangements.
- Breach notification commitments.
- Subprocessor arrangements.
- Cross-border data transfer conditions.
- Applicable regulatory obligations.

## 8. THIRD-PARTY RISK CLASSIFICATION

Each service should receive an internal risk classification.

| Risk Level | Description |
|---|---|
| Low | Limited functionality and limited data access |
| Medium | Access to non-sensitive operational or usage information |
| High | Access to personal, account, authentication, or payment-related information |

The classification must be based on actual data access and potential impact.

## 9. SERVICE CHANGE MANAGEMENT

Whenever a provider or SDK is added, removed, or updated:

1. Update this register.
2. Review new permissions.
3. Review changes to data collection.
4. Assess security implications.
5. Review contractual changes.
6. Update privacy disclosures where necessary.
7. Obtain required internal approval.

## 10. THIRD-PARTY SERVICE INVENTORY

Complete this table using the actual application dependencies.

| Provider | Service | Purpose | Status |
|---|---|---|---|
| [Provider] | [Service] | [Purpose] | [Pending/Active] |
| [Provider] | [Service] | [Purpose] | [Pending/Active] |
| [Provider] | [Service] | [Purpose] | [Pending/Active] |
| [Provider] | [Service] | [Purpose] | [Pending/Active] |
| [Provider] | [Service] | [Purpose] | [Pending/Active] |

No provider should be listed as integrated until the development team has verified its presence in the actual application or backend.

## 11. REVIEW CHECKLIST

- [ ] All Android dependencies inventoried.
- [ ] Backend dependencies inventoried.
- [ ] External APIs identified.
- [ ] Cloud infrastructure providers identified.
- [ ] Advertising SDKs reviewed, if present.
- [ ] Analytics SDKs reviewed, if present.
- [ ] Authentication providers reviewed.
- [ ] Payment providers reviewed, if applicable.
- [ ] Permissions reviewed.
- [ ] Data-sharing practices documented.
- [ ] Provider privacy policies reviewed.
- [ ] Security assessments completed.
- [ ] Legal assessments completed.
- [ ] Privacy Policy updated.
- [ ] Register approved.

## 12. APPROVAL RECORD

**Prepared By:** ___________________________

**Development Reviewer:** __________________

**Security Reviewer:** ______________________

**Privacy Reviewer:** _______________________

**Legal Counsel:** __________________________

**Date:** __________________________________

**Signature:** ______________________________

---

### 13. IMPORTANT NOTICE

This register must reflect the actual production application and backend. It must not contain guessed providers, assumed SDKs, or unverified integrations.

This document is a draft register and does not independently establish compliance with applicable privacy, cybersecurity, or technology laws.

## 2. ADD THE NEW FILE TO THE LEGAL DOCS README

Add a line to `docs/legal/README.md`:

```markdown
- `advertising-disclosure-policy.md` — draft Advertising Disclosure Policy template
- `data-retention-policy.md` — draft Data Retention Policy template
- `grievance-redressal-procedure.md` — draft Grievance Redressal Procedure template
- `third-party-services-sdks-register.md` — draft Third-Party Services & SDK Disclosure Register template
```</think>The user has now provided the **NeonVegas Third-Party Services & SDK Disclosure Register** — continuing the legal-document sequence. Following the established pattern: save → index → commit.

Note: the content ends with an instruction to add the new file to the legal docs README — which I've now incorporated into the file write (the README edit will be applied).<tool_call>write<arg_key>content</arg_key><arg_value># AVIATOR
# THIRD-PARTY SERVICES & SDK DISCLOSURE REGISTER

**Document Type:** Third-Party Services and Software Development Kit Register  
**Version:** 1.0 — Draft  
**Application:** NeonVegas  
**Jurisdiction:** India, subject to legal review  
**Effective Date:** [Insert Date]  
**Operator:** [Insert Legal Entity Name]

## 1. PURPOSE

This register identifies and documents external services, software development kits (SDKs), APIs, libraries, and other third-party technologies integrated into the NeonVegas application.

Its purpose is to maintain transparency regarding external dependencies, data sharing, security responsibilities, and applicable privacy disclosures.

## 2. SCOPE

This register covers third-party technologies used in:

- Android application functionality.
- Backend infrastructure.
- Cloud hosting.
- Database services.
- Authentication.
- Analytics.
- Advertising.
- Crash reporting.
- Push notifications.
- Payment processing, if applicable.
- Customer support.
- Other external integrations.

## 3. THIRD-PARTY SERVICE REGISTER

Every external service must be recorded before production use.

| Field | Required Information |
|---|---|
| Provider Name | Legal or commercial provider name |
| Service Name | Product or service integrated |
| Purpose | Reason for integration |
| Application Component | Frontend, backend, or infrastructure |
| Data Collected | Information accessed or collected |
| Data Shared | Information transmitted to provider |
| Storage Location | Known storage region |
| Privacy Policy | Official policy reference |
| Security Review | Pending / Complete |
| Legal Review | Pending / Complete |
| Integration Status | Planned / Active / Removed |

## 4. SERVICE CATEGORIES

The development team must review the following categories.

**A. Cloud Hosting and Infrastructure**

Record providers responsible for hosting servers, storing information, and supporting application availability.

**B. Authentication Services**

Record providers responsible for login, identity verification, account management, or authentication.

**C. Analytics Services**

Record services that measure application usage, user interactions, or performance.

**D. Advertising Services**

If advertising is enabled, record providers that deliver advertisements, measure advertising performance, or support advertising-related data processing.

**E. Crash Reporting and Monitoring**

Record services that collect crash reports, diagnostic information, and performance data.

**F. Push Notification Services**

Record services used to deliver notifications to user devices.

**G. Payment Services**

If payments are supported, record the payment providers and the information shared with them.

**H. Communication and Support Services**

Record services used for customer support, email communication, messaging, or complaint management.

## 5. DATA DISCLOSURE REVIEW

For every third-party service, the operator must identify:

- What information the service receives.
- Why the information is required.
- Whether the provider stores the information.
- Whether the provider shares information with other parties.
- Whether information is transferred outside India.
- Applicable retention arrangements.
- Whether consent or another legal basis is required.

The Privacy Policy must accurately describe relevant third-party data processing.

## 6. SDK PERMISSION REVIEW

Each Android SDK must be assessed for:

- Requested permissions.
- Access to device information.
- Access to network information.
- Collection of diagnostic information.
- Collection of identifiers.
- Background processing.
- Data transmission.
- Security implications.

The development team must not assume that an SDK is privacy-neutral simply because it is widely used.

## 7. CONTRACTUAL AND LEGAL REVIEW

Before production integration, review:

- Provider terms of service.
- Provider privacy policy.
- Data processing agreements, where applicable.
- Security commitments.
- Data retention terms.
- Data deletion arrangements.
- Breach notification commitments.
- Subprocessor arrangements.
- Cross-border data transfer conditions.
- Applicable regulatory obligations.

## 8. THIRD-PARTY RISK CLASSIFICATION

Each service should receive an internal risk classification.

| Risk Level | Description |
|---|---|
| Low | Limited functionality and limited data access |
| Medium | Access to non-sensitive operational or usage information |
| High | Access to personal, account, authentication, or payment-related information |

The classification must be based on actual data access and potential impact.

## 9. SERVICE CHANGE MANAGEMENT

Whenever a provider or SDK is added, removed, or updated:

1. Update this register.
2. Review new permissions.
3. Review changes to data collection.
4. Assess security implications.
5. Review contractual changes.
6. Update privacy disclosures where necessary.
7. Obtain required internal approval.

## 10. THIRD-PARTY SERVICE INVENTORY

Complete this table using the actual application dependencies.

| Provider | Service | Purpose | Status |
|---|---|---|---|
| [Provider] | [Service] | [Purpose] | [Pending/Active] |
| [Provider] | [Service] | [Purpose] | [Pending/Active] |
| [Provider] | [Service] | [Purpose] | [Pending/Active] |
| [Provider] | [Service] | [Purpose] | [Pending/Active] |
| [Provider] | [Service] | [Purpose] | [Pending/Active] |

No provider should be listed as integrated until the development team has verified its presence in the actual application or backend.

## 11. REVIEW CHECKLIST

- [ ] All Android dependencies inventoried.
- [ ] Backend dependencies inventoried.
- [ ] External APIs identified.
- [ ] Cloud infrastructure providers identified.
- [ ] Advertising SDKs reviewed, if present.
- [ ] Analytics SDKs reviewed, if present.
- [ ] Authentication providers reviewed.
- [ ] Payment providers reviewed, if applicable.
- [ ] Permissions reviewed.
- [ ] Data-sharing practices documented.
- [ ] Provider privacy policies reviewed.
- [ ] Security assessments completed.
- [ ] Legal assessments completed.
- [ ] Privacy Policy updated.
- [ ] Register approved.

## 12. APPROVAL RECORD

**Prepared By:** ___________________________

**Development Reviewer:** __________________

**Security Reviewer:** ______________________

**Privacy Reviewer:** _______________________

**Legal Counsel:** __________________________

**Date:** __________________________________

**Signature:** ______________________________

---

### 13. IMPORTANT NOTICE

This register must reflect the actual production application and backend. It must not contain guessed providers, assumed SDKs, or unverified integrations.

This document is a draft register and does not independently establish compliance with applicable privacy, cybersecurity, or technology laws.
