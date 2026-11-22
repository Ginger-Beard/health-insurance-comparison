import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: 'Health Plan Cost Comparison',
  description: 'Compare health plans and estimate your annual costs',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
