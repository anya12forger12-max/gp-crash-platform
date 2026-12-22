import { useNavigate } from "react-router-dom";
import { ART, PageFrame, PageIntro } from "../../components/visual-system.js";
import { Button, Card } from "@gp/ui";

/**
 * Legal Disclaimer screen.
 *
 * Mirrors docs/legal/legal-disclaimer.md for in-app reading. The full template
 * (no warranty, liability cap, free-play scope, geographic/age restrictions,
 * third-party services, governing law) is served here from the committed copy —
 * keep this in sync with that file until a CMS or backend-served legal page
 * replaces it.
 */

export function LegalDisclaimerScreen() {
  const navigate = useNavigate();
  return (
    <PageFrame>
      <PageIntro
        eyebrow="Policy · draft for review"
        title="Legal Disclaimer"
        artwork={ART.casino}
        description="Read the committed document copy below. Draft pending legal review."
        actions={
          <Button variant="ghost" size="sm" onClick={() => navigate(-1)}>← Back</Button>
        }
      />

      <div className="mx-auto w-full max-w-3xl">
      <Card className="p-4 border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-sm)] leading-relaxed">
        <p className="mt-2 text-[var(--text-xs)] text-[var(--text-muted)]">
          Version: <strong>1.0</strong>
        </p>

        <h2 className="mt-6 text-[var(--text-base)] font-bold text-[var(--text)]">Important Notice</h2>
        <p className="mb-2 text-[var(--text)]">
          This document is a template only. It has not been reviewed by qualified legal counsel and is not suitable
          for production use without legal review and adaptation to your jurisdiction, business model, and
          applicable laws. Using this document without legal review may create legal exposure.
        </p>

        <h2 className="mt-6 text-[var(--text-base)] font-bold text-[var(--text)]">1. No Warranty</h2>
        <p className="mb-2 text-[var(--text)]">
          The NeonVegas application and all associated services are provided &quot;as is&quot; and &quot;as available&quot;,
          without warranty of any kind, express or implied, including but not limited to warranties of merchantability,
          fitness for a particular purpose, title, or non-infringement.
        </p>

        <h2 className="mt-6 text-[var(--text-base)] font-bold text-[var(--text)]">2. Limitation of Liability</h2>
        <p className="mb-2 text-[var(--text)]">
          To the maximum extent permitted by applicable law, the Company shall not be liable for any indirect,
          incidental, special, consequential, or punitive damages, or any loss of profits or revenues, whether
          incurred directly or indirectly, or any loss of data, use, goodwill, or other intangible losses, resulting
          from the application or its use. Nothing in this disclaimer excludes or limits liability for death or
          personal injury caused by negligence, fraud, or any liability which cannot be excluded or limited by
          applicable law.
        </p>

        <h2 className="mt-6 text-[var(--text-base)] font-bold text-[var(--text)]">3. No Real-Money Gambling</h2>
        <p className="mb-2 text-[var(--text)]">
          NeonVegas is offered as a free-play social gaming application unless and until the Company has obtained all
          required gaming licenses in each jurisdiction where real-money play is offered and has separately notified
          users that real-money features are enabled. Users in jurisdictions where real-money online gaming is
          prohibited or restricted must not attempt to use any real-money features.
        </p>

        <h2 className="mt-6 text-[var(--text-base)] font-bold text-[var(--text)]">4. Geographic Restrictions</h2>
        <p className="mb-2 text-[var(--text)]">
          The application may not be available or lawful in all jurisdictions. Users access the application from
          other locations at their own initiative and are responsible for compliance with local laws.
        </p>

        <h2 className="mt-6 text-[var(--text-base)] font-bold text-[var(--text)]">5. Age Restriction</h2>
        <p className="mb-2 text-[var(--text)]">
          Users must meet the minimum age requirement applicable in their jurisdiction. Age attestation controls
          are implemented, but the Company does not knowingly permit underage access where prohibited by law.
        </p>

        <h2 className="mt-6 text-[var(--text-base)] font-bold text-[var(--text)]">6. Third-Party Services</h2>
        <p className="mb-2 text-[var(--text)]">
          The application may integrate with third-party services (hosting, authentication, analytics, advertising,
          notifications). These services operate under their own terms and privacy policies.
        </p>

        <h2 className="mt-6 text-[var(--text-base)] font-bold text-[var(--text)]">7. Governing Law</h2>
        <p className="mb-2 text-[var(--text)]">
          This disclaimer shall be governed by the laws of [Jurisdiction], without regard to its conflict of law
          principles, subject to applicable mandatory consumer protection legislation.
        </p>

        <h2 className="mt-6 text-[var(--text-base)] font-bold text-[var(--text)]">Contact</h2>
        <p className="mb-2 text-[var(--text)]">
          For questions concerning this disclaimer, contact the grievance officer at{" "}
          <strong>[Official Contact Email]</strong>.
        </p>

        <p className="mt-6 text-[var(--text-xs)] text-[var(--text-muted)]">
          This document is a template. Have it reviewed by qualified legal counsel before use in production.
        </p>
      </Card>
      </div>
    </PageFrame>
  );
}
