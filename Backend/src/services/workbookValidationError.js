'use strict';

class WorkbookValidationError extends Error {
    constructor(message) {
        super(message);
        this.name = 'WorkbookValidationError';
    }
}

module.exports = { WorkbookValidationError };
