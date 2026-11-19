/** The private Alice P8 cohort is Chrome-only, including direct workspace builds. */
if(process.env.SMIRK_PRIVATE_CHROME_CANDIDATE)throw new Error('Firefox refuses a private Chrome cohort.');
