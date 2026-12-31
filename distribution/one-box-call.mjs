// Why: the run graph draws a matrix as one box; an empty value stays out of the job names.
export const ONE_BOX_CALL = `
    strategy:
      matrix:
        group: [""]`;
