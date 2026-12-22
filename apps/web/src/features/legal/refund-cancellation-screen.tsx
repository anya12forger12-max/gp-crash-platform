import { useNavigate } from "react-router-dom";
import { ART, PageFrame, PageIntro } from "../../components/visual-system.js";
import { Button, Card } from "@gp/ui";

/**
 * Refund & Cancellation Policy screen.
 *
 * Displays the committed refund and cancellation policy so players can read
 * it from the app. Content is recorded from docs/legal/refund-cancellation-policy.md
 * — keep this in sync with that file until a CMS or backend-served legal page
 * replaces it.
 */
export function RefundCancellationPolicyScreen() {
  const navigate = useNavigate();
  return (
    <PageFrame>
      <PageIntro
        eyebrow="Policy · draft for review"
        title="Refund & Cancellation Policy"
        artwork={ART.casino}
        description="Read the committed document copy below. Draft pending legal review."
        actions={
          <Button variant="ghost" size="sm" onClick={() => navigate(-1)}>← Back</Button>
        }
      />
      <p className="mt-2 text-[var(--text-xs)] text-[var(--text-muted)]">
        Last updated: <span className="font-semibold">[DD/MM/YYYY]</span> —
        Document status:{" "}
        <span className="font-semibold text-[var(--warning)]">Draft — Pending Legal Review</span>
      </p>

      <div className="mx-auto w-full max-w-3xl">
      <Card className="p-4 overflow-y-auto max-h-[60vh] border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-sm)] leading-relaxed">
        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          1. No Refunds
        </h2>
        <p className="mb-2 text-[var(--text)]">
          All purchases, deposits, wagers, and payments made through the NeonVegas
          application ("the Application") are final and non-refundable. Once a
          transaction is completed and confirmed, no refund will be issued for any
          reason, including but not limited to:
        </p>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Dissatisfaction with the Application or any game outcome</li>
          <li>Accidental or mistaken transactions</li>
          <li>Change of mind</li>
          <li>Account suspension or termination</li>
          <li>Technical issues or service interruptions</li>
          <li>Jurisdictional restrictions that prevent continued use</li>
        </ul>
        <p className="mb-2 text-[var(--text)]">
          By completing a payment, you expressly acknowledge and agree that the
          payment is non-refundable.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          2. No Cancellations
        </h2>
        <p className="mb-2 text-[var(--text)]">
          All bets, wagers, deposits, and transactions placed through the
          Application are irrevocable once confirmed. You may not cancel,
          reverse, or withdraw:
        </p>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Any placed bet or wager</li>
          <li>Any deposit or funds transfer</li>
          <li>Any confirmed transaction</li>
        </ul>
        <p className="mb-2 text-[var(--text)]">
          Confirmation of a transaction constitutes final acceptance. There is no
          cooling-off period, grace period, or cancellation window for any
          transaction conducted through the Application.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          3. No Exceptions
        </h2>
        <p className="mb-2 text-[var(--text)]">
          This no-refund, no-cancellation policy applies without exception. The
          Company does not make exceptions for:
        </p>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Personal or financial hardship</li>
          <li>Technical errors or user error</li>
          <li>Disputes over game results or outcomes</li>
          <li>Account access issues</li>
          <li>Geographic restrictions or travel</li>
          <li>Any other reason whatsoever</li>
        </ul>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          3. Deposits
        </h2>
        <p className="mb-2 text-[var(--text)]">
          All deposits made to your Account are final. Once deposited, funds may
          be used to place bets or wagers within the Application but cannot be
          withdrawn as a refund. You may only withdraw winnings in accordance
          with the withdrawal terms set out in these terms and any applicable
          payment gateway terms.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          4. Withdrawals
        </h2>
        <p className="mb-2 text-[var(--text)]">
          Withdrawals, where available, are processed subject to the terms set
          out in the Terms of Service and any applicable payment gateway
          agreement. A withdrawal request is not a cancellation or refund of
          prior deposits or wagers. Once a withdrawal is processed and
          confirmed, it is final and cannot be reversed.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          5. No Chargebacks
        </h2>
        <p className="mb-2 text-[var(--text)]">
          You agree not to initiate any chargeback, reversal, or other reversal
          of payment through your payment provider or bank for any transaction
          made through the Application. Initiating a chargeback may result in:
        </p>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Immediate suspension or termination of your Account</li>
          <li>Permanent ban from the Application</li>
          <li>Referral to collections or appropriate legal authorities</li>
          <li>Additional fees or penalties as permitted by applicable law</li>
        </ul>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          6. Service Interruptions
        </h2>
        <p className="mb-2 text-[var(--text)]">
          The Company is not responsible for refunds or compensation due to:
        </p>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Service outages or downtime</li>
          <li>Server or network failures</li>
          <li>Maintenance or updates</li>
          <li>Force majeure events (including natural disasters, war, civil unrest, pandemics, or government actions)</li>
          <li>Third-party service provider failures</li>
        </ul>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          7. Jurisdiction
        </h2>
        <p className="mb-2 text-[var(--text)]">
          This Refund & Cancellation Policy is governed by the laws of{" "}
          [Jurisdiction], without regard to its conflict of law principles,
          subject to applicable mandatory consumer protection legislation.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          8. Contact
        </h2>
        <p className="mb-2 text-[var(--text)]">
          For questions concerning this Refund &amp; Cancellation Policy:
        </p>
        <p className="mb-2 text-[var(--text)]">
          Application: NeonVegas<br />
          Company / Owner: [Legal Name]<br />
          Contact Email: [Official Contact Email]<br />
          Registered Address: [Complete Registered Address]
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          9. Changes to This Policy
        </h2>
        <p className="mb-2 text-[var(--text)]">
          The Company may update this Refund & Cancellation Policy from time to
          time. The updated version will be published through the Application or
          official website. Continued use of the Application after changes take
          effect constitutes acceptance of the updated policy.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          10. Disclaimer of Reliance
        </h2>
        <p className="mb-2 text-[var(--text)]">
          You acknowledge that you have read this Refund & Cancellation Policy,
          understand it, and agree to be bound by it. Your use of the
          Application constitutes your acceptance of this no-refund,
          no-cancellation policy in its entirety.
        </p>

        <p className="mt-4 text-[var(--text-xs)] text-[var(--text-muted)]">
          This document is a template. Have it reviewed by qualified legal
          counsel before use in production.
        </p>
      </Card>
      </div>
    </PageFrame>
  );
}
