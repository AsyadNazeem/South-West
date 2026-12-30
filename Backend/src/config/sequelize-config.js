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
        logging: false,
        pool: {
            max: 1,
            min: 0,
            acquire: 15000,
            idle: 1000,
            evict: 1000
        },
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
