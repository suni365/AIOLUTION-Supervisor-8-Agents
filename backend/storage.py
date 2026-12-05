import os

from sqlalchemy import JSON, Column, Integer, MetaData, String, Table, create_engine

metadata = MetaData()
workflows = Table(
    "workflows", metadata,
    Column("id", String(36), primary_key=True),
    Column("version", Integer, nullable=False),
    Column("document", JSON, nullable=False),
)
database = create_engine(os.getenv("DATABASE_URL", "sqlite:///./aiolution.db"))
