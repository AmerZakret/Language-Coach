export function Brand({ animate = false }: { animate?: boolean }) {
  return <svg className={animate ? "lugani-brand lugani-brand-motion" : "lugani-brand"} viewBox="0 0 510 140" role="img" aria-label="Lugani">
    <path className="upper" fill="var(--l-logo-upper, #356859)" d="M2 85V49C2 22 23 3 48 3h26c3 0 4 3 1 5-12 11-19 25-19 41v36z"/>
    <path className="lower" fill="#FF9800" d="M71 51h54v30c0 28-21 50-49 50H45c-3 0-4-3-1-5 16-12 27-29 27-49z"/>
    <path className="letters" fill="currentColor" fillRule="evenodd" d="M158 18h16v79h31v15h-47z"/>
    <path className="letters" fill="currentColor" fillRule="evenodd" transform="translate(29)" d="M186 47h15v36c0 10 5 16 13 16s16-7 16-17V47h16v65h-14l-1-8c-5 6-11 10-21 10-15 0-24-11-24-29z M307 56l1-9h14v58c0 22-14 35-34 35-13 0-23-5-31-12l8-11c6 5 13 9 22 9 13 0 20-7 20-20v-5c-5 6-12 10-22 10-17 0-30-14-30-32s13-33 31-33c9 0 16 4 21 10zm-36 23c0 11 7 19 18 19 10 0 18-8 18-19s-8-19-18-19c-11 0-18 8-18 19z M333 56c8-7 18-10 28-10 17 0 26 8 26 25v41h-14l-1-7c-5 6-12 9-21 9-13 0-22-8-22-20 0-14 12-22 31-22h12c0-9-4-13-13-13-7 0-14 3-20 7zm39 26h-11c-10 0-16 4-16 10 0 5 4 9 11 9 8 0 16-5 16-13z M397 47h14l1 8c5-6 12-9 20-9 15 0 24 10 24 26v40h-15V76c0-11-5-16-13-16-9 0-16 7-16 17v35h-15z M467 47h15v65h-15z M484 28a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0z"/>
  </svg>;
}
