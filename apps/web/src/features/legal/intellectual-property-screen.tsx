import { useNavigate } from "react-router-dom";
import { ART, PageFrame, PageIntro } from "../../components/visual-system.js";
import { Button, Card } from "@gp/ui";

/**
 * Intellectual Property Policy screen.
 *
 * Displays the IP policy so players can read it from the app.
 * Content is recorded from docs/legal/intellectual-property-policy.md — keep this
 * in sync with that file until a CMS or backend-served legal page replaces it.
 */
export function IntellectualPropertyPolicyScreen() {
  const navigate = useNavigate();
  return (
    <PageFrame>
      <PageIntro
        eyebrow="Policy · draft for review"
        title="Intellectual Property Policy"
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
          1. Introduction
        </h2>
        <p className="mb-2 text-[var(--text)]">
          This policy explains the intellectual property rights associated with
          NeonVegas and the procedures for reporting suspected intellectual property
          violations.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          2. Ownership
        </h2>
        <p className="mb-2 text-[var(--text)]">
          Unless otherwise specified, the following materials may be owned by NeonVegas
          or its authorized licensors:
        </p>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Application source code</li>
          <li>Software architecture</li>
          <li>User interface designs</li>
          <li>Logos and trademarks</li>
          <li>Graphics and illustrations</li>
          <li>Original text and documentation</li>
          <li>Proprietary databases</li>
          <li>Original audio and visual materials</li>
        </ul>
        <p className="mb-2 text-[var(--text)]">
          NeonVegas or its licensors retain all rights, title, and interest in and to
          the Application, including all intellectual property rights therein. No
          ownership is transferred to you by your use of the Application.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          3. Permitted Use
        </h2>
        <p className="mb-2 text-[var(--text)]">
          Users may access and use NeonVegas for its intended purposes, subject to the
          Terms of Service.
        </p>
        <p className="mb-2 text-[var(--text)]">
          Users may not reproduce, distribute, modify, sell, or commercially exploit
          protected materials without appropriate authorization from NeonVegas or its
          authorized licensors.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          4. Third-Party Intellectual Property
        </h2>
        <p className="mb-2 text-[var(--text)]">
          Third-party trademarks, software, images, and other materials remain the
          property of their respective owners.
        </p>
        <p className="mb-2 text-[var(--text)]">
          Their use does not imply ownership or endorsement by NeonVegas, and nothing in
          the Application grants you any right or license to use third-party
          intellectual property.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          5. User-Submitted Content
        </h2>
        <p className="mb-2 text-[var(--text)]">
          Where users submit content, they retain ownership of their intellectual
          property, subject to any limited permissions necessary to operate the
          relevant Application features.
        </p>
        <p className="mb-2 text-[var(--text)]">
          Users must have the necessary rights or permissions to submit such content.
          By submitting content, you grant NeonVegas a non-exclusive, royalty-free
          license to use, host, store, reproduce, modify, create derivative works,
          communicate, publish, publicly perform, publicly display, and distribute
          such content solely as necessary to operate and improve the Application.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          6. Copyright Complaints
        </h2>
        <p className="mb-2 text-[var(--text)]">
          Rights holders may submit complaints concerning suspected infringement.
        </p>
        <p className="mb-2 text-[var(--text)]">
          A complaint should include:
        </p>
        <ul className="mb-2 text-[var(--text)] list-disc pl-5 space-y-1">
          <li>Name and contact information of the complainant</li>
          <li>Identification of the protected work claimed to have been infringed</li>
          <li>
            Identification of the allegedly infringing material and its location
            within the Application
          </li>
          <li>Explanation of the alleged infringement</li>
          <li>Supporting evidence</li>
          <li>
            A declaration that the information supplied is accurate and that the
            complainant is the owner or authorized to act on behalf of the owner of
            an exclusive right that is allegedly infringed
          </li>
        </ul>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          7. Review and Action
        </h2>
        <p className="mb-2 text-[var(--text)]">
          NeonVegas may review complaints and take appropriate action, including
          restricting access to disputed material where legally justified.
        </p>
        <p className="mb-2 text-[var(--text)]">
          False or abusive complaints may be rejected, and NeonVegas reserves the right
          to terminate the accounts of users who submit repeated or abusive
          complaints.
        </p>

        <h2 className="text-[var(--text-base)] font-bold text-[var(--text)] mb-2">
          8. Contact
        </h2>
        <p className="mb-2 text-[var(--text)]">
          Intellectual Property Contact: [Name / Designation]
        </p>
        <p className="mb-2 text-[var(--text)]">
          Email: [IP Contact Email]
        </p>
        <p className="mb-2 text-[var(--text)]">
          Address: [Registered Address]
        </p>

        <p className="mt-4 text-[var(--text-xs)] text-[var(--text-muted)]">
          This document is a template. Have it reviewed by qualified legal counsel
          before use in production.
        </p>
      </Card>
      </div>
    </PageFrame>
  );
}
