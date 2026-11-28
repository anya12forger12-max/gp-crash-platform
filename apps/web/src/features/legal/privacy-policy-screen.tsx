import { useNavigate } from "react-router-dom";
import { ART, PageFrame, PageIntro } from "../../components/visual-system.js";
import { Button, Card } from "@gp/ui";

/**
 * Privacy Policy screen.
 *
 * Displays the committed privacy document so players can read it from the app.
 * Content is rendered from docs/legal/privacy-policy.md — keep this in sync
 * with that file until a CMS or backend-served legal page replaces it.
 */
export function PrivacyPolicyScreen() {
  const navigate = useNavigate();
  return (
    <PageFrame>
      <PageIntro
        eyebrow="Policy · draft for review"
        title="Privacy Policy"
        artwork={ART.casino}
        description="Read the committed document copy below. Draft pending legal review."
        actions={
          <Button variant="ghost" size="sm" onClick={() => navigate(-1)}>← Back</Button>
        }
      />
      <p className="mt-2 text-[var(--text-xs)] text-[var(--text-muted)]">
        Last updated: <span className="font-semibold">[DD/MM/YYYY]</span> —
        Document status: <span className="font-semibold text-[var(--warning)]">Draft — Pending Legal Review</span>
      </p>

      <div className="mx-auto w-full max-w-3xl">
      <Card className="p-4 overflow-y-auto max-h-[60vh] border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-sm)] leading-relaxed">
        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">1. INTRODUCTION</h2>
        <p className="mb-2 text-[var(--text)]">
          Welcome to NeonVegas. NeonVegas ("we", "our", "us" or the "Company") respects the privacy of individuals who use
          our mobile application, website and associated services.
        </p>
        <p className="mb-2 text-[var(--text)]">
          This Privacy Policy explains how we collect, use, process, store, share and protect personal information when
          individuals access or use NeonVegas. This policy applies to users of the NeonVegas Android application, users
          accessing associated websites, registered account holders, individuals contacting customer support, and
          individuals interacting with our digital services.
        </p>
        <p className="mb-2 text-[var(--text)]">
          By using NeonVegas, users acknowledge this Privacy Policy, subject to applicable requirements concerning consent
          and other lawful grounds for processing.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">2. INFORMATION WE COLLECT</h2>
        <p className="mb-2 text-[var(--text)]">
          Depending on the features used and the actual application implementation, NeonVegas may collect the following
          categories of information.
        </p>

        <h3 className="text-[var(--text-sm)] font-semibold text-[var(--text)] mt-3">2.1 Personal Identification Information</h3>
        <p className="mb-2 text-[var(--text)]">
          Information provided during registration or account management may include: full name, where requested;
          username; email address; mobile number; account identification number; date of birth, where legally
          necessary; other information voluntarily provided by the user.
        </p>

        <h3 className="text-[var(--text-sm)] font-semibold text-[var(--text)] mt-3">2.2 Account and Authentication Information</h3>
        <p className="mb-2 text-[var(--text)]">
          We may process: account credentials; authentication tokens; account status; login timestamps; password
          recovery information; account security records. Passwords will not be stored in readable plain-text form.
          Appropriate security practices will be used for credential protection.
        </p>

        <h3 className="text-[var(--text-sm)] font-semibold text-[var(--text)] mt-3">2.3 Device and Technical Information</h3>
        <p className="mb-2 text-[var(--text)]">
          Depending on the technical implementation, we may collect: device manufacturer and model; operating system
          version; application version; device identifiers, where permitted; IP address; network information;
          application crash reports; diagnostic logs; security-related information.
        </p>

        <h3 className="text-[var(--text-sm)] font-semibold text-[var(--text)] mt-3">2.4 Application Usage Information</h3>
        <p className="mb-2 text-[var(--text)]">
          We may collect information about how users interact with NeonVegas, including: features accessed; session
          information; application activity; usage timestamps; interaction records; preferences and settings; technical
          events.
        </p>

        <h3 className="text-[var(--text-sm)] font-semibold text-[var(--text)] mt-3">2.5 Communication Information</h3>
        <p className="mb-2 text-[var(--text)]">
          When users contact us, we may collect: support messages; email correspondence; complaint information;
          feedback; attachments voluntarily provided; other information necessary to respond to requests.
        </p>

        <h3 className="text-[var(--text-sm)] font-semibold text-[var(--text)] mt-3">2.6 Additional Information</h3>
        <p className="mb-2 text-[var(--text)]">
          If additional features require specific information, we will provide appropriate disclosures before collecting
          or processing that information. We will not claim to collect information that the application does not
          actually access.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">3. HOW WE COLLECT INFORMATION</h2>
        <p className="mb-2 text-[var(--text)]">
          Information may be collected through the following methods:
        </p>
        <p className="mb-2 text-[var(--text)]">
          <strong>Direct collection</strong>: Account registration; profile management; contact forms; customer
          support; user-submitted information.
        </p>
        <p className="mb-2 text-[var(--text)]">
          <strong>Automatic collection</strong>: Application activity; technical logs; device information; security
          monitoring; application diagnostics.
        </p>
        <p className="mb-2 text-[var(--text)]">
          <strong>Third-party services</strong>: Authentication providers; hosting providers; analytics services;
          advertising providers; other integrated technology services. The actual collection methods will depend on
          the features enabled in the deployed application.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">4. PURPOSES OF DATA PROCESSING</h2>
        <p className="mb-2 text-[var(--text)]">
          We may use personal information for the following purposes: creating and managing user accounts; providing
          application services; authenticating users; maintaining application functionality; improving application
          performance; providing customer support; detecting suspicious or unauthorized activity; maintaining
          application security; troubleshooting technical problems; communicating important service updates;
          preventing fraud and misuse; meeting legal and regulatory obligations; maintaining records where legally
          required. We will process information only for specified and lawful purposes.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">5. LEGAL BASIS AND USER CONSENT</h2>
        <p className="mb-2 text-[var(--text)]">
          Personal information will be processed in accordance with applicable data protection legislation. Where
          consent is required, users will be provided with appropriate information about: the personal data being
          collected; the purpose of processing; the manner of processing; how consent can be withdrawn; available
          privacy rights; methods of submitting privacy requests. Consent will not be treated as valid merely because a
          user has downloaded or opened the application where separate consent is legally required.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">6. DATA SHARING AND DISCLOSURE</h2>
        <p className="mb-2 text-[var(--text)]">
          NeonVegas does not sell personal information as a commercial product. However, information may be shared with
          authorized parties where necessary for legitimate and lawful purposes. These parties may include:
        </p>
        <p className="mb-2 text-[var(--text)]">
          <strong>Infrastructure Providers:</strong> Providers responsible for hosting, cloud storage, databases and
          application infrastructure.<br />
          <strong>Authentication Providers:</strong> Third-party services used to support account registration,
          verification and authentication.<br />
          <strong>Analytics Providers:</strong> Services used to understand application performance, usage patterns
          and technical issues.<br />
          <strong>Advertising Providers:</strong> Advertising networks and related services, if integrated into
          NeonVegas.<br />
          <strong>Legal and Regulatory Authorities:</strong> Information may be disclosed when required by applicable
          law, court orders or lawful government requests.<br />
          <strong>Professional Service Providers:</strong> Authorized legal, technical, security and compliance service
          providers where necessary.
        </p>
        <p className="mb-2 text-[var(--text)]">
          We will take reasonable steps to ensure that service providers handle information appropriately and
          consistently with applicable legal requirements.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">7. THIRD-PARTY SERVICES AND SDKs</h2>
        <p className="mb-2 text-[var(--text)]">
          NeonVegas may use third-party software development kits (SDKs), APIs and external services. Depending on the
          integrations implemented, these may include: cloud infrastructure SDKs; authentication SDKs; analytics SDKs;
          crash-reporting tools; advertising SDKs; notification services. Third-party providers may independently
          process certain information according to their own privacy policies and contractual arrangements. A list of
          active third-party providers and their purposes will be maintained and disclosed where required. Users should
          review the relevant third-party privacy policies.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">8. COOKIES AND TRACKING TECHNOLOGIES</h2>
        <p className="mb-2 text-[var(--text)]">
          The NeonVegas website or application may use cookies, tracking technologies or similar mechanisms where
          implemented. These technologies may be used for: session management; authentication; security; analytics;
          performance monitoring; user preferences; advertising measurement, where applicable. Users will be provided
          with appropriate controls and disclosures where required by law.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">9. DATA STORAGE AND SECURITY</h2>
        <p className="mb-2 text-[var(--text)]">
          We take reasonable technical and organizational measures to protect personal information against:
          unauthorized access; unauthorized disclosure; accidental loss; alteration; destruction; misuse. Security
          measures may include: secure authentication; encrypted network communications; password hashing; database
          access restrictions; role-based access control; server security monitoring; backup procedures; security
          incident management; restricted administrative access. Security measures will be implemented according to the
          sensitivity and nature of the information processed. No electronic system can guarantee absolute security.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">10. DATA RETENTION</h2>
        <p className="mb-2 text-[var(--text)]">
          Personal information will be retained only for the period necessary to fulfil the purposes for which it was
          collected or processed, subject to applicable legal requirements. Retention periods may depend on: account
          status; service requirements; security requirements; legal obligations; dispute resolution; regulatory
          requirements. When information is no longer required, it will be securely deleted or anonymized, subject to
          applicable retention obligations.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">11. USER PRIVACY RIGHTS</h2>
        <p className="mb-2 text-[var(--text)]">
          Subject to applicable Indian law, users may have rights relating to their personal information, including:
          the right to access information about personal data processing; the right to request correction of
          inaccurate information; the right to request completion of personal information; the right to request
          erasure of personal information; the right to withdraw consent where processing is based on consent; the
          right to submit privacy-related grievances; the right to nominate another individual where provided by
          applicable law.
        </p>
        <p className="mb-2 text-[var(--text)]">
          Users may exercise applicable rights by contacting the official privacy contact listed in this policy.
          Requests will be handled in accordance with applicable legal requirements.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">12. ACCOUNT DELETION AND DATA ERASURE</h2>
        <p className="mb-2 text-[var(--text)]">
          Users may request account deletion through the following application pathway, once implemented:
          <strong>NeonVegas → Settings → Account → Delete Account</strong>. If this option is unavailable, users may
          submit a request through: [Official Privacy Email]. Following a verified request:
        </p>
        <ol className="mb-2 text-[var(--text)] list-disc list-inside">
          <li>The account deletion request will be reviewed.</li>
          <li>The user's identity may be verified where reasonably necessary.</li>
          <li>Personal information eligible for deletion will be erased.</li>
          <li>Information that must legally be retained may be preserved for the required period.</li>
          <li>Users will be informed of the outcome where required.</li>
        </ol>
        <p className="mb-2 text-[var(--text)]">
          Deleting an account does not necessarily result in immediate deletion of every record where legal retention
          obligations apply.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">13. CHILDREN'S PRIVACY</h2>
        <p className="mb-2 text-[var(--text)]">
          NeonVegas will comply with applicable legal requirements relating to children's personal data. Where applicable
          law requires verifiable parental or guardian consent, appropriate mechanisms must be implemented before
          processing such data. The application will not knowingly process children's personal information in a manner
          prohibited by applicable law. Age restrictions will be communicated to users where required.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">14. INTERNATIONAL DATA TRANSFERS</h2>
        <p className="mb-2 text-[var(--text)]">
          Depending on the infrastructure providers and services used, personal information may be stored or processed
          in locations outside India. Any international transfer of personal information will be subject to applicable
          Indian data protection legislation and restrictions imposed by competent authorities.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">15. DATA BREACHES AND SECURITY INCIDENTS</h2>
        <p className="mb-2 text-[var(--text)]">
          In the event of a personal data breach, the Company will take appropriate steps to: investigate the
          incident; identify affected systems and information; contain and mitigate the incident; implement corrective
          security measures; notify affected individuals and authorities where legally required. Applicable statutory
          reporting requirements and timelines will be followed.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">16. PRIVACY POLICY UPDATES</h2>
        <p className="mb-2 text-[var(--text)]">
          We may update this Privacy Policy when necessary to reflect: changes to application features; changes in data
          collection practices; new third-party integrations; changes in legal requirements; security improvements;
          operational changes. The updated policy will be published through the application or official website. The
          latest revision date will be displayed at the beginning of the document. Where required, users will be
          notified of material changes and asked to provide consent again where legally necessary.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">17. GRIEVANCE REDRESSAL</h2>
        <p className="mb-2 text-[var(--text)]">
          Users may submit complaints or concerns relating to: personal information collection; unauthorized data
          processing; privacy violations; account information; data correction; data deletion; consent withdrawal;
          other privacy-related matters.
        </p>
        <p className="mb-2 text-[var(--text-sm)] text-[var(--text-muted)]">
          <strong>Grievance Officer:</strong> [Full Name]<br />
          <strong>Designation:</strong> [Designation]<br />
          <strong>Email:</strong> [Official Grievance Email]<br />
          <strong>Address:</strong> [Registered Address]<br />
          <strong>Working Hours:</strong> [Business Hours]
        </p>
        <p className="mb-2 text-[var(--text)]">
          Complaints will be addressed within the timelines prescribed by applicable law.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">18. CONTACT INFORMATION</h2>
        <p className="mb-2 text-[var(--text-sm)] text-[var(--text-muted)]">
          <strong>Application Name:</strong> NeonVegas<br />
          <strong>Application Owner:</strong> [Legal Name of Individual / Company]<br />
          <strong>Privacy Email:</strong> [Official Privacy Email]<br />
          <strong>Support Email:</strong> [Official Support Email]<br />
          <strong>Registered Address:</strong> [Complete Registered Address]<br />
          <strong>Website:</strong> [Official Website URL]
        </p>

        <p className="mt-4 text-[var(--text-xs)] text-[var(--text-muted)]">
          **END OF PRIVACY POLICY**
        </p>
        <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
          Document Version: 1.0 — Document Status: Draft — Pending Legal Review
        </p>
      </Card>
      </div>
    </PageFrame>
  );
}
