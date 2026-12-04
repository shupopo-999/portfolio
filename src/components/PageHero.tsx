import React from 'react';

type Props = {
  title: string;
  eyebrow?: string;
  className?: string;
  children?: React.ReactNode;
  aside?: React.ReactNode;
};

export default function PageHero({ title, eyebrow, className = '', children, aside }: Props) {
  return (
    <section className={`portfolio-hero ${className}`.trim()}>
      <div className="portfolio-hero-content">
        {eyebrow && <p className="portfolio-hero-eyebrow">{eyebrow}</p>}
        <h1>{title}</h1>
        {children}
      </div>
      {aside}
    </section>
  );
}
