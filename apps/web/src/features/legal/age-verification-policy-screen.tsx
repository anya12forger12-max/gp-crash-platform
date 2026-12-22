import { useNavigate } from "react-router-dom";
import { ART, PageFrame, PageIntro } from "../../components/visual-system.js";
import { Button, Card } from "@gp/ui";

/**
 * Age Verification & Child Protection Policy screen.
 *
 * Displays the committed age verification and child protection policy so players
 * can read it from the app. Content is recorded from
 * docs/legal/age-verification-child-protection-policy.md — keep this in sync
 * with that file until a CMS or backend-served legal page replaces it.
 */
export function AgeVerificationPolicyScreen() {
  const navigate = useNavigate();
  return (
    <PageFrame>
      <PageIntro
        eyebrow="Policy · draft for review"
        title="Age Verification & Child Protection Policy"
        artwork={ART.casino}
        description="Read the committed document copy below. Draft pending legal review."
        actions={
          <Button variant="ghost" size="sm" onClick={() => navigate(-1)}>← Back</Button>
        }
      />
      <p className="mt-2 text-[var(--text-xs)] text-[var(--text-muted)]">
        Last updated: <span className="font-semibold">[DD/MM/YYYY]</span> —
        Document status:{" "}
        <span className="font-semibold text-[var(--warning)]">
          Draft — Pending Legal Review
        </span>
      </p>

      <div className="mx-auto w-full max-w-3xl">
      <Card className="p-4 overflow-y-auto max-h-[60vh] border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-sm)] leading-relaxed">
        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          1. PURPOSE
        </h2>
        <p className="mb-2 text-[var(--text)]">
          This policy establishes the requirements for determining user age,
          controlling access to age-restricted features, protecting children,
          and handling accounts that do not satisfy the application's approved
          eligibility requirements.
        </p>
        <p className="mb-2 text-[var(--text)]">
          The objective is to ensure that NeonVegas does not expose children to
          inappropriate, restricted, or legally prohibited functionality.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          2. SCOPE
        </h2>
        <p className="mb-2 text-[var(--text)]">
          This policy applies to:
        </p>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Account registration.</li>
          <li>User age declarations.</li>
          <li>Age-assurance procedures.</li>
          <li>Account access.</li>
          <li>Advertising and promotional content.</li>
          <li>User-generated content, if available.</li>
          <li>Multiplayer and communication features, if available.</li>
          <li>Personal information relating to children.</li>
          <li>Account suspension and deletion procedures.</li>
        </ul>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          3. AGE ELIGIBILITY
        </h2>
        <p className="mb-2 text-[var(--text)]">
          The application operator must establish a minimum permitted user age
          after obtaining legal advice.
        </p>
        <p className="mb-2 text-[var(--text)]">
          <strong className="text-[var(--text)]">Approved minimum age:</strong>{" "}
          [Insert age after legal review]
        </p>
        <p className="mb-2 text-[var(--text)]">
          The approved minimum age must be displayed clearly during registration
          and in the Terms of Service.
        </p>
        <p className="mb-2 text-[var(--text)]">
          Users who do not meet the applicable eligibility requirements must not
          be permitted to access restricted functionality.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          4. AGE-ASSURANCE MECHANISM
        </h2>
        <p className="mb-2 text-[var(--text)]">
          The operator must select an age-assurance method appropriate to the
          legal requirements and risks of the application.
        </p>
        <p className="mb-2 text-[var(--text)]">
          Possible methods for professional assessment include:
        </p>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Age declaration during registration.</li>
          <li>Appropriate age-assurance technology.</li>
          <li>Verification through an authorised provider.</li>
          <li>Additional verification where legally required.</li>
        </ul>
        <p className="mb-2 text-[var(--text)]">
          The selected method must be proportionate and must avoid unnecessary
          collection of identity information.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          5. CHILD DATA PROTECTION
        </h2>
        <p className="mb-2 text-[var(--text)]">
          Where children's personal information is processed, the operator must:
        </p>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Identify applicable child-data protection requirements.</li>
          <li>Obtain legally required parental or guardian consent.</li>
          <li>Avoid unnecessary collection of personal information.</li>
          <li>Apply appropriate access restrictions.</li>
          <li>Protect children's information against unauthorised access.</li>
          <li>Review advertising and profiling practices.</li>
          <li>Establish procedures for handling parental or guardian requests.</li>
        </ul>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          6. REGISTRATION CONTROLS
        </h2>
        <p className="mb-2 text-[var(--text)]">
          During registration, the application should:
        </p>
        <ol className="mb-2 text-[var(--text)] list-decimal pl-5 space-y-1">
          <li>Display its minimum age requirement.</li>
          <li>Collect only necessary age-related information.</li>
          <li>Apply the approved eligibility checks.</li>
          <li>Prevent access where requirements are not met.</li>
          <li>Provide clear information about the decision.</li>
          <li>Avoid retaining unnecessary verification documents.</li>
        </ol>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          7. AGE-RESTRICTED FEATURES
        </h2>
        <p className="mb-2 text-[var(--text)]">
          The operator must identify any functionality that requires additional
          age restrictions.
        </p>
        <p className="mb-2 text-[var(--text)]">
          Potential examples include:
        </p>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Certain interactive features.</li>
          <li>Communication and messaging.</li>
          <li>Community participation.</li>
          <li>Advertising categories.</li>
          <li>Payment-related functionality, if present.</li>
          <li>Other legally restricted services.</li>
        </ul>
        <p className="mb-2 text-[var(--text)]">
          The development team must implement the restrictions approved by legal
          counsel.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          8. ADVERTISING AND CHILD SAFETY
        </h2>
        <p className="mb-2 text-[var(--text)]">
          If advertisements are displayed:
        </p>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Advertising must follow applicable age-related restrictions.</li>
          <li>Inappropriate advertising must be prevented.</li>
          <li>Advertising providers must be assessed.</li>
          <li>Personalised advertising involving children must be reviewed carefully.</li>
          <li>Advertising disclosures must be clear.</li>
          <li>Third-party SDK data collection must be reviewed.</li>
        </ul>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          9. HANDLING INELIGIBLE ACCOUNTS
        </h2>
        <p className="mb-2 text-[var(--text)]">
          If the operator discovers that an account does not meet the
          application's age requirements:
        </p>
        <ol className="mb-2 text-[var(--text)] list-decimal pl-5 space-y-1">
          <li>Restrict access as required.</li>
          <li>Review the account using an approved procedure.</li>
          <li>Notify the relevant user or guardian where appropriate.</li>
          <li>Provide a process for correcting inaccurate age information.</li>
          <li>Handle personal information in accordance with applicable law.</li>
          <li>Delete information when required, subject to lawful retention obligations.</li>
        </ol>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          10. PARENTAL OR GUARDIAN REQUESTS
        </h2>
        <p className="mb-2 text-[var(--text)]">
          Where applicable, a parent or guardian must have access to an
          appropriate contact channel for:
        </p>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Asking about the processing of a child's information.</li>
          <li>Submitting relevant privacy requests.</li>
          <li>Requesting correction of inaccurate information.</li>
          <li>Requesting deletion where legally applicable.</li>
          <li>Raising child-safety concerns.</li>
        </ul>
        <p className="mb-2 text-[var(--text)]">
          The operator must verify the authority of the requesting person using
          an appropriate, proportionate procedure.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          11. REPORTING AND COMPLAINTS
        </h2>
        <p className="mb-2 text-[var(--text)]">
          Users and guardians must be able to report:
        </p>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Suspected underage access.</li>
          <li>Inappropriate content.</li>
          <li>Unsafe interactions.</li>
          <li>Misuse of children's information.</li>
          <li>Other child-safety concerns.</li>
        </ul>
        <p className="mb-2 text-[var(--text)]">
          Reports should be reviewed by an assigned responsible person within an
          appropriate timeframe.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          12. DATA RETENTION
        </h2>
        <p className="mb-2 text-[var(--text)]">
          Age-verification information must be retained only for a justified and
          legally permitted period.
        </p>
        <p className="mb-2 text-[var(--text)]">
          The operator should:
        </p>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Document what age-related information is collected.</li>
          <li>Avoid retaining full identity documents unless necessary and lawful.</li>
          <li>Restrict access to verification records.</li>
          <li>Establish deletion procedures.</li>
          <li>Document applicable legal retention requirements.</li>
        </ul>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          13. RESPONSIBILITIES
        </h2>
        <p className="mb-2 text-[var(--text)]">
          <strong className="text-[var(--text)]">Application Operator:</strong>
          Establishes and enforces age eligibility rules.
        </p>
        <p className="mb-2 text-[var(--text)]">
          <strong className="text-[var(--text)]">Development Team:</strong>
          Implements age-assurance and access restrictions.
        </p>
        <p className="mb-2 text-[var(--text)]">
          <strong className="text-[var(--text)]">Privacy Representative:</strong>
          Oversees child-data handling and privacy requests.
        </p>
        <p className="mb-2 text-[var(--text)]">
          <strong className="text-[var(--text)]">Moderation / Support Team:</strong>
          Handles child-safety reports where relevant.
        </p>
        <p className="mb-2 text-[var(--text)]">
          <strong className="text-[var(--text)]">Legal Counsel:</strong>
          Determines applicable age requirements and approves the final controls.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          14. IMPLEMENTATION CHECKLIST
        </h2>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Minimum age determined by legal counsel.</li>
          <li>Age requirements displayed during registration.</li>
          <li>Appropriate age-assurance method selected.</li>
          <li>Age-data processing assessed.</li>
          <li>Parental or guardian consent requirements reviewed.</li>
          <li>Age-restricted features identified.</li>
          <li>Advertising restrictions reviewed.</li>
          <li>Ineligible-account procedure implemented.</li>
          <li>Parent or guardian contact process established.</li>
          <li>Child-safety reporting process tested.</li>
          <li>Data retention and deletion controls implemented.</li>
        </ul>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          15. APPROVAL RECORD
        </h2>
        <p className="mb-2 text-[var(--text)]">
          Prepared By: ______________________________
        </p>
        <p className="mb-2 text-[var(--text)]">
          Legal Reviewer: ___________________________
        </p>
        <p className="mb-2 text-[var(--text)]">
          Professional Details: ______________________
        </p>
        <p className="mb-2 text-[var(--text)]">
          Date: ____________________________________
        </p>
        <p className="mb-2 text-[var(--text)]">
          Signature: ________________________________
        </p>

        <p className="mt-4 text-[var(--text-xs)] text-[var(--text-muted)]">
          This document is a draft. The operator must obtain qualified legal
          advice on applicable Indian child-protection, age-assurance, privacy,
          and gaming-related requirements before implementation or release.
        </p>
      </Card>
      </div>
    </PageFrame>
  );
}
