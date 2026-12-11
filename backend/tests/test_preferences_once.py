from app.routers.preferences import claim_once


async def test_claim_once_only_first_time(db, user):
    assert (await claim_once("novedades-1", db, user)) == {"first": True}
    assert (await claim_once("novedades-1", db, user)) == {"first": False}
    assert (await claim_once("novedades-2", db, user)) == {"first": True}
