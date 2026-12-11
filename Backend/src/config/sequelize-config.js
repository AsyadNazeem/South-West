require("dotenv").config();

const {
    requiresStagingProtection,
    assertStagingConfiguration
} = require('./stagingEnvironment');

if (requiresStagingProtection()) {
    assertStagingConfiguration();
}

module.exports = {
    development: {
        username: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        host: process.env.DB_HOST,
        port: process.env.DB_PORT,
        dialect: "mysql",
        timezone: "+05:30",
        dialectOptions: {
            timezone: "+05:30"
        },
    },

    test: {
        username: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        host: process.env.DB_HOST,
        port: process.env.DB_PORT,
        dialect: "mysql",
        timezone: "+05:30",
        dialectOptions: {
            timezone: "+05:30"
        },
    },

    production: {
        username: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        host: process.env.DB_HOST,
        port: process.env.DB_PORT,
        dialect: "mysql",
        timezone: "+05:30",
        dialectOptions: {
            timezone: "+05:30"
        },
    },
};
