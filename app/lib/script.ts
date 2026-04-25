import "dotenv/config";
import { PrismaClient } from "../../generated/prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";


const connectionString = `${process.env.DATABASE_URL}`;

const adapter = new PrismaBetterSqlite3({url : connectionString});

const prisma = new PrismaClient({adapter});

async function main() {
    const searchQueries = await prisma.searchQuery.findMany();
    console.log(searchQueries);
}

main();