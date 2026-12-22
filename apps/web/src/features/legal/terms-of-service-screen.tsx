import { useNavigate } from "react-router-dom";
import { ART, PageFrame, PageIntro } from "../../components/visual-system.js";
import { Button, Card } from "@gp/ui";

/**
 * Terms of Service screen.
 *
 * Displays the committed terms document so players can read it from the app.
 * Content is rendered from docs/legal/terms-of-service.md — keep this in sync
 * with that file until a CMS or backend-served legal page replaces it.
 */
export function TermsOfServiceScreen() {
  const navigate = useNavigate();
  return (
    <PageFrame>
      <PageIntro
        eyebrow="Policy · draft for review"
        title="Terms of Service"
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
          Welcome to NeonVegas. These Terms of Service ("Terms") govern access to and use of the NeonVegas mobile
          application, website, software, features and associated services (collectively referred to as the "Services").
        </p>
        <p className="mb-2 text-[var(--text)]">
          These Terms constitute an agreement between the user ("User", "you" or "your") and the owner or operator of
          NeonVegas ("Company", "we", "us" or "our").
        </p>
        <p className="mb-2 text-[var(--text)]">
          By registering for, accessing or using NeonVegas, you acknowledge that you have read and understood these Terms
          and agree to comply with them. If you do not agree with these Terms, you must discontinue using the Services.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">2. ELIGIBILITY</h2>
        <p className="mb-2 text-[var(--text)]">
          Users may access NeonVegas only if they satisfy the eligibility requirements applicable to the Services and their
          jurisdiction.
        </p>
        <p className="mb-2 text-[var(--text)]">
          Users agree that information provided during registration is accurate and complete; they have the legal
          capacity required to accept these Terms; their use of the application complies with applicable laws; and they
          are not prohibited from accessing the Services under applicable law.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">3. ACCOUNT REGISTRATION</h2>
        <p className="mb-2 text-[var(--text)]">
          Certain features of NeonVegas may require users to register and create an account. Users are responsible for
          providing accurate registration information, maintaining the confidentiality of account credentials, preventing
          unauthorized access to their accounts, notifying the Company of suspected account compromise, and keeping their
          account information updated. Users must not impersonate another individual or create accounts using fraudulent
          information.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">4. APPLICATION SERVICES AND FEATURES</h2>
        <p className="mb-2 text-[var(--text)]">
          NeonVegas provides digital services and application functionality through its mobile application and associated
          infrastructure. The Company reserves the right to introduce new features, modify existing features, improve
          application performance, remove outdated functionality, and temporarily restrict certain services for
          maintenance or security purposes.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">5. USER RESPONSIBILITIES</h2>
        <p className="mb-2 text-[var(--text)]">
          Users agree to use NeonVegas responsibly and lawfully, and must not violate applicable laws; attempt
          unauthorized access to application systems; interfere with application infrastructure; exploit software
          vulnerabilities; distribute malicious software; manipulate application data or functionality without
          authorization; impersonate other users; harass, threaten or abuse other users; distribute unlawful or harmful
          content; use the application for fraudulent purposes; or attempt to disrupt the experience of other users.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">6. PROHIBITED ACTIVITIES</h2>
        <p className="mb-2 text-[var(--text)]">
          The following activities are prohibited: unauthorized access; software manipulation (reverse engineering,
          modifying, decompiling); automated abuse (unauthorized bots, scripts); fraudulent activity (false identities,
          misleading information); security interference (attempting to damage, disable, overload or compromise
          application infrastructure). The Company may investigate suspected violations and take appropriate action in
          accordance with applicable law.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">7. USER CONTENT AND COMMUNICATION</h2>
        <p className="mb-2 text-[var(--text)]">
          Where NeonVegas allows users to submit, upload, publish or communicate content, users remain responsible for the
          content they provide. Users must not submit content that violates applicable law, infringes intellectual
          property rights, contains threats or harassment, promotes fraudulent activity, contains malicious software, or
          violates the rights or privacy of another person. The Company may remove or restrict content that violates
          these Terms or applicable legal requirements.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">8. INTELLECTUAL PROPERTY RIGHTS</h2>
        <p className="mb-2 text-[var(--text)]">
          All intellectual property associated with NeonVegas — including application software, source code, user interface
          designs, graphics and illustrations, logos and branding, text and documentation, proprietary databases, and
          original application materials — belongs to the Company or its respective licensors, unless otherwise stated.
          Users are granted a limited, personal, non-exclusive and non-transferable right to access and use the Services
          for their intended purposes. Users may not reproduce, redistribute, commercially exploit or modify protected
          materials without appropriate authorization.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">9. THIRD-PARTY SERVICES</h2>
        <p className="mb-2 text-[var(--text)]">
          NeonVegas may integrate services provided by third parties (cloud hosting providers, authentication services,
          analytics services, advertising networks, communication services, and other external technology providers).
          Third-party services may operate under separate terms and privacy policies. The Company will provide relevant
          disclosures where required by applicable law.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">10. ADVERTISEMENTS</h2>
        <p className="mb-2 text-[var(--text)]">
          The application may display advertisements or promotional materials, depending on the features enabled.
          Advertisements may be provided by the Company or third-party advertising providers. Advertisements may contain
          links to external websites; third-party advertisers may have separate privacy practices; the Company does not
          necessarily endorse every third-party advertisement.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">11. SERVICE AVAILABILITY AND MAINTENANCE</h2>
        <p className="mb-2 text-[var(--text)]">
          The Company will make reasonable efforts to maintain the availability and performance of NeonVegas. However,
          uninterrupted access cannot be guaranteed. Services may be temporarily unavailable because of scheduled
          maintenance, software updates, server failures, network interruptions, security incidents, technical problems,
          regulatory requirements, or circumstances beyond reasonable control. The Company may modify or discontinue any
          feature where reasonably necessary and subject to applicable law.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">12. ACCOUNT SUSPENSION AND TERMINATION</h2>
        <p className="mb-2 text-[var(--text)]">
          The Company may suspend, restrict or terminate an account where these Terms are violated; fraudulent activity
          is identified; application security is threatened; unauthorized access is detected; or required by applicable
          law or a competent authority. Where appropriate and legally permissible, users will be informed of the reason
          for suspension or termination. Users may request account closure through available application settings or by
          contacting official support. Termination does not remove obligations that legally survive termination.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">13. PRIVACY AND PERSONAL DATA</h2>
        <p className="mb-2 text-[var(--text)]">
          The Company may collect and process personal information in connection with the operation of NeonVegas. The
          collection, use, storage, sharing and protection of personal information are governed by the separate NeonVegas
          Privacy Policy. Users should review the Privacy Policy to understand how their information is handled.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">14. SECURITY</h2>
        <p className="mb-2 text-[var(--text)]">
          The Company will implement reasonable technical and organizational measures to protect its application
          infrastructure and user information. Users must not attempt to bypass security controls or interfere with the
          application's security mechanisms. Users should report suspected vulnerabilities or security incidents through
          the official support channel.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">15. DISCLAIMERS</h2>
        <p className="mb-2 text-[var(--text)]">
          NeonVegas is provided subject to the features, functionality and availability described within the application.
          To the extent permitted by applicable law, the Company does not guarantee that the Services will always be
          uninterrupted; that all technical errors will be immediately resolved; that every feature will be available on
          every device; or that the application will remain compatible with all operating systems or device
          configurations. Nothing in this section excludes consumer rights or other legal protections that cannot be
          excluded under applicable law.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">16. LIMITATION OF LIABILITY</h2>
        <p className="mb-2 text-[var(--text)]">
          To the maximum extent permitted by applicable law, the Company shall not be responsible for indirect or
          consequential losses arising from circumstances beyond its reasonable control. The Company remains responsible
          for liabilities that cannot legally be excluded or restricted. Nothing in these Terms limits rights or
          remedies available to users under mandatory consumer protection or other applicable legislation.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">17. INDEMNIFICATION</h2>
        <p className="mb-2 text-[var(--text)]">
          To the extent permitted by applicable law, users may be responsible for losses or claims arising directly from
          their unlawful conduct, intentional misuse of the Services or material violation of these Terms. This
          provision does not remove any statutory rights or protections available to users.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">18. CHANGES TO THESE TERMS</h2>
        <p className="mb-2 text-[var(--text)]">
          The Company may revise these Terms from time to time. Updated versions will be published through the NeonVegas
          mobile application, the official website, and other appropriate communication channels. The updated document
          will display its revision date. Where legally required, users will receive notice or be asked to provide
          renewed consent. Continued use of the Services after changes take effect will be subject to applicable legal
          requirements concerning acceptance of updated terms.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">19. GOVERNING LAW</h2>
        <p className="mb-2 text-[var(--text)]">
          These Terms shall be governed by the applicable laws of India. Any disputes shall be addressed through the
          competent legal forums in accordance with applicable Indian law. Nothing in this section restricts mandatory
          consumer rights or statutory remedies.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">20. GRIEVANCE REDRESSAL</h2>
        <p className="mb-2 text-[var(--text)]">
          Users may submit complaints relating to account access, application functionality, unauthorized activity, user
          conduct, privacy concerns or violations of these Terms.
        </p>
        <p className="mb-2 text-[var(--text-sm)] text-[var(--text-muted)]">
          <strong>Grievance Officer:</strong> [Name / Designation]<br />
          <strong>Email:</strong> [Grievance Email]<br />
          <strong>Address:</strong> [Registered Address]<br />
          <strong>Working Hours:</strong> [Business Hours]
        </p>
        <p className="mb-2 text-[var(--text)]">
          Complaints will be handled within the timelines prescribed by applicable law.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">21. SEVERABILITY</h2>
        <p className="mb-2 text-[var(--text)]">
          If any provision of these Terms is determined to be invalid or unenforceable, the remaining provisions will
          continue to apply to the extent legally permissible.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">22. ENTIRE AGREEMENT</h2>
        <p className="mb-2 text-[var(--text)]">
          These Terms, together with the NeonVegas Privacy Policy and any additional policies expressly incorporated into
          them, constitute the agreement governing use of the Services. Where additional service-specific terms apply,
          they will be presented to users separately where required.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mt-4">23. CONTACT INFORMATION</h2>
        <p className="mb-2 text-[var(--text-sm)] text-[var(--text-muted)]">
          <strong>Application:</strong> NeonVegas<br />
          <strong>Company / Owner:</strong> [Legal Name]<br />
          <strong>Support Email:</strong> [Official Support Email]<br />
          <strong>Registered Address:</strong> [Complete Address]<br />
          <strong>Website:</strong> [Official Website URL]
        </p>

        <p className="mt-4 text-[var(--text-xs)] text-[var(--text-muted)]">
          **END OF TERMS OF SERVICE**
        </p>
        <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
          Document Version: 1.0 — Document Status: Draft — Pending Legal Review
        </p>
      </Card>
      </div>
    </PageFrame>
  );
}
