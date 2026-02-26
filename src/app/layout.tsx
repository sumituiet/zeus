import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Zeus Restaurant Agent',
  description: 'AI-powered restaurant ordering assistant',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
