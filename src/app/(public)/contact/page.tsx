import Link from "next/link";
import { ContactForm } from "@/components/site/ContactForm";
import { PageHeader, Prose, Section } from "@/components/site/PageParts";
import { pageMetadata } from "@/lib/site-metadata";
import { siteConfig } from "@/lib/site";

export const metadata = pageMetadata("Contact", "Get in touch with the Sutra team about the product, support or partnerships.", "/contact");
export const dynamic = "force-dynamic";

export default function ContactPage() {
  const { contactEmail, securityEmail } = siteConfig();
  return (
    <>
      <PageHeader title="Contact" lead="Questions about Sutra, feedback or something not working? Send us a message." />
      <Prose>
        <div className="grid gap-10 md:grid-cols-[1fr_16rem]">
          <Section title="Send a message">
            <p>Fill in the form and we will reply to the email address you provide. Please do not include passwords, API keys or other secrets.</p>
            <ContactForm />
          </Section>
          <aside className="space-y-6 text-sm text-[var(--text-secondary)]">
            {contactEmail && (
              <div>
                <h2 className="font-semibold text-[var(--text-primary)]">Email</h2>
                <p className="mt-1"><a className="text-[var(--accent)] underline underline-offset-4" href={`mailto:${contactEmail}`}>{contactEmail}</a></p>
              </div>
            )}
            <div>
              <h2 className="font-semibold text-[var(--text-primary)]">Security issues</h2>
              <p className="mt-1">
                {securityEmail
                  ? <>Report vulnerabilities to <a className="text-[var(--accent)] underline underline-offset-4" href={`mailto:${securityEmail}`}>{securityEmail}</a>. See the <Link href="/security">security page</Link>.</>
                  : <>Please read the <Link href="/security">security page</Link> before reporting a vulnerability.</>}
              </p>
            </div>
          </aside>
        </div>
      </Prose>
    </>
  );
}
